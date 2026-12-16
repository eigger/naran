use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;
use std::time::Duration;

use sysinfo::{ProcessesToUpdate, System};
use tauri::{async_runtime::Mutex, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[cfg(windows)]
const FILE_SHARE_READ: u32 = 1;
#[cfg(windows)]
const ERROR_SHARING_VIOLATION: i32 = 32;

#[cfg(windows)]
const APP_PROCESS_NAME: &str = "naran.exe";
#[cfg(not(windows))]
const APP_PROCESS_NAME: &str = "naran";

pub struct UpdateState {
    runtime_lock: io::Result<File>,
    pending: Mutex<Option<PendingUpdate>>,
}

impl UpdateState {
    pub fn new(runtime_lock: io::Result<File>) -> Self {
        Self {
            runtime_lock,
            pending: Mutex::default(),
        }
    }

    fn ensure_install_allowed(&self) -> Result<(), String> {
        self.runtime_lock
            .as_ref()
            .map(|_| ())
            .map_err(|error| error.to_string())
    }
}

struct PendingUpdate {
    update: Update,
    bytes: Option<Vec<u8>>,
}

fn open_runtime_lock(path: &Path) -> io::Result<File> {
    // These handles coexist for all app processes. The NSIS update takes the same
    // file exclusively before touching the installed files.
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(file) => drop(file),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;

        OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)
    }
    #[cfg(unix)]
    {
        // Advisory shared lock: app processes coexist, an exclusive locker conflicts.
        let file = OpenOptions::new().read(true).open(path)?;
        match file.try_lock_shared() {
            Ok(()) => Ok(file),
            Err(std::fs::TryLockError::WouldBlock) => Err(io::ErrorKind::WouldBlock.into()),
            Err(std::fs::TryLockError::Error(e)) => Err(e),
        }
    }
}

pub fn runtime_lock_conflict(error: &io::Error) -> bool {
    #[cfg(windows)]
    {
        error.raw_os_error() == Some(ERROR_SHARING_VIOLATION)
    }
    #[cfg(unix)]
    {
        error.kind() == io::ErrorKind::WouldBlock
    }
}

pub fn lock_running_app() -> io::Result<File> {
    let dir = crate::settings::data_dir();
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("running.lock");
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match open_runtime_lock(&path) {
            Err(e) if runtime_lock_conflict(&e) && std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            result => return result,
        }
    }
}

fn other_instances_running() -> Result<bool, String> {
    let mut system = System::new()
        .map_err(|error| format!("Could not check for other Naran instances: {error}"))?;
    system.refresh_processes(ProcessesToUpdate::All, true);
    let current = std::process::id();
    Ok(system.processes().iter().any(|(pid, process)| {
        pid.as_u32() != current && process.name().eq_ignore_ascii_case(APP_PROCESS_NAME)
    }))
}

const RELEASES_URL: &str = "https://github.com/eigger/naran/releases/latest";
const PACKAGE_UPDATE_ERROR: &str = "This installation is updated through its package";

fn appimage_set(value: Option<OsString>) -> bool {
    value.is_some_and(|v| !v.is_empty())
}

/// The updater can only replace the running binary on Linux when it is an AppImage;
/// .deb/.rpm installs must be updated through the package.
fn self_update_supported() -> bool {
    if cfg!(target_os = "linux") {
        appimage_set(std::env::var_os("APPIMAGE"))
    } else {
        true
    }
}

#[tauri::command]
pub fn can_self_update() -> bool {
    self_update_supported()
}

#[tauri::command]
pub fn open_releases_page() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let status = std::process::Command::new("xdg-open")
            .arg(RELEASES_URL)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("xdg-open exited with {status}"))
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err(format!("Open {RELEASES_URL} in a browser"))
    }
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<Option<String>, String> {
    let mut pending = state.pending.try_lock().map_err(|e| e.to_string())?;
    *pending = None;
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .version_comparator(|current, release| {
            release.version.pre.is_empty() && release.version > current
        })
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let version = update.as_ref().map(|update| update.version.clone());
    *pending = update.map(|update| PendingUpdate {
        update,
        bytes: None,
    });
    Ok(version)
}

#[tauri::command]
pub async fn download_update(state: State<'_, UpdateState>) -> Result<bool, String> {
    if !self_update_supported() {
        return Err(PACKAGE_UPDATE_ERROR.into());
    }
    state.ensure_install_allowed()?;
    let mut pending = state.pending.try_lock().map_err(|e| e.to_string())?;
    let pending = pending.as_mut().ok_or("Check for an update first")?;
    if other_instances_running()? {
        return Ok(false);
    }
    if pending.bytes.is_none() {
        pending.update.timeout = Some(Duration::from_secs(120));
        pending.bytes = Some(
            pending
                .update
                .download(|_, _| {}, || {})
                .await
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(true)
}

#[tauri::command]
pub async fn install_update(state: State<'_, UpdateState>) -> Result<bool, String> {
    if !self_update_supported() {
        return Err(PACKAGE_UPDATE_ERROR.into());
    }
    state.ensure_install_allowed()?;
    let pending = state.pending.try_lock().map_err(|e| e.to_string())?;
    let pending = pending.as_ref().ok_or("Check for an update first")?;
    let bytes = pending.bytes.as_ref().ok_or("Download the update first")?;
    // Keep supporting older Naran processes, which do not hold the running lock.
    if other_instances_running()? {
        return Ok(false);
    }
    pending.update.install(bytes).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appimage_env_must_be_non_empty() {
        assert!(!appimage_set(None));
        assert!(!appimage_set(Some(OsString::new())));
        assert!(appimage_set(Some(OsString::from("/opt/Naran.AppImage"))));
    }

    #[test]
    fn inaccessible_runtime_lock_disables_installation() {
        let error = io::Error::from(io::ErrorKind::PermissionDenied);
        assert!(!runtime_lock_conflict(&error));
        assert!(UpdateState::new(Err(error))
            .ensure_install_allowed()
            .is_err());
    }

    #[cfg(windows)]
    #[test]
    fn running_apps_share_the_file_and_exclude_the_installer() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("running.lock");
        let first = open_runtime_lock(&path).unwrap();
        let second = open_runtime_lock(&path).unwrap();
        use std::os::windows::fs::OpenOptionsExt;
        let exclusive = || OpenOptions::new().read(true).share_mode(0).open(&path);
        assert_eq!(
            exclusive().unwrap_err().raw_os_error(),
            Some(ERROR_SHARING_VIOLATION)
        );
        drop(first);
        assert!(exclusive().is_err());
        drop(second);
        let installer = exclusive().unwrap();
        assert_eq!(
            open_runtime_lock(&path).unwrap_err().raw_os_error(),
            Some(ERROR_SHARING_VIOLATION)
        );
        drop(installer);
        assert!(open_runtime_lock(&path).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn running_apps_share_the_lock_and_exclude_the_installer() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("running.lock");
        let first = open_runtime_lock(&path).unwrap();
        let second = open_runtime_lock(&path).unwrap();
        let exclusive = || {
            let file = OpenOptions::new().read(true).open(&path).unwrap();
            file.try_lock().map(|()| file)
        };
        assert!(matches!(
            exclusive(),
            Err(std::fs::TryLockError::WouldBlock)
        ));
        drop(first);
        assert!(exclusive().is_err());
        drop(second);
        let installer = exclusive().unwrap();
        let error = open_runtime_lock(&path).unwrap_err();
        assert!(runtime_lock_conflict(&error));
        drop(installer);
        assert!(open_runtime_lock(&path).is_ok());
    }
}
