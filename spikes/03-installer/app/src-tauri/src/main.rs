// Spike 3: minimal app to verify install, package identity, update and uninstall.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;

#[derive(Serialize)]
struct Info {
    version: String,
    args: Vec<String>,
    package_identity: Option<String>,
    exe: String,
}

fn package_identity() -> Option<String> {
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    let mut len: u32 = 0;
    unsafe {
        GetCurrentPackageFullName(&mut len, std::ptr::null_mut());
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        if GetCurrentPackageFullName(&mut len, buf.as_mut_ptr()) != 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len.saturating_sub(1) as usize]))
    }
}

fn info_now(app: &tauri::AppHandle) -> Info {
    Info {
        version: app.package_info().version.to_string(),
        args: std::env::args().skip(1).collect(),
        package_identity: package_identity(),
        exe: std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default(),
    }
}

#[tauri::command]
fn info(app: tauri::AppHandle) -> Info {
    info_now(&app)
}

/// One line per start in %TEMP%\naran-spike3.log so runs can be checked without the UI.
fn log_start(app: &tauri::AppHandle) {
    use std::io::Write;
    let i = info_now(app);
    let line = format!(
        "{} version={} identity={} args={:?}\n",
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        i.version,
        i.package_identity.as_deref().unwrap_or("none"),
        i.args
    );
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::env::temp_dir().join("naran-spike3.log")) {
        let _ = f.write_all(line.as_bytes());
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            log_start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![info])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
