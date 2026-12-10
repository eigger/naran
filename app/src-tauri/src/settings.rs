//! User settings stored in `%APPDATA%\Naran\settings.json` (never in the install folder).
//!
//! Loading is lenient per field: one invalid value falls back to its default and the remaining
//! fields are kept. A file that is not valid JSON (or has invalid fields) is copied to
//! `settings.json.bak` before the next save overwrites it.

use std::path::{Path, PathBuf};

use naran_core::{
    folder::{EntryStatus, FileFilter},
    Error,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const FONT_SIZE_RANGE: (u32, u32) = (9, 28);
pub const COLLAPSE_RANGE: (u32, u32) = (3, 1000);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileViewMode {
    #[default]
    Split,
    Unified,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MissingLinesDisplay {
    None,
    Box,
    #[default]
    Label,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineTone {
    #[default]
    Soft,
    Vivid,
    Minimal,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// `system` | `light` | `dark`
    pub theme: String,
    /// `system` | `ko` | `en`
    pub language: String,
    /// Editor font size in px.
    pub font_size: u32,
    /// Unchanged regions with at least this many lines are collapsed.
    pub collapse_min_lines: u32,
    /// Folder compare: entry names to skip.
    pub exclude_names: Vec<String>,
    /// File filter selected for the next folder comparison.
    pub file_filter: FileFilter,
    /// Last applied custom pattern list; absent in legacy preset-only settings.
    pub file_patterns: Option<String>,
    /// View mode selected for the next file comparison.
    pub file_view_mode: FileViewMode,
    /// Folder result statuses selected for the next comparison. Empty means all.
    pub folder_statuses: Vec<EntryStatus>,
    /// Show folder comparison results as a flat list of files.
    pub folder_files_only: bool,
    /// Folder compare: `true` verifies file contents, `false` trusts size + modification time.
    pub compare_contents: bool,
    /// File compare: lines that differ only in whitespace are equal.
    pub ignore_whitespace: bool,
    /// File compare: lines that differ only in letter case are equal.
    pub ignore_case: bool,
    /// File compare: blank lines are excluded from matching.
    pub ignore_blank_lines: bool,
    /// File compare display option: draw spaces and tabs.
    pub show_whitespace: bool,
    /// File compare display option: color the text by language (on by default).
    pub syntax_highlight: bool,
    /// Split view missing-lines gap appearance: `none` | `box` | `label`.
    pub missing_lines_display: MissingLinesDisplay,
    /// Whole-line diff background intensity: `soft` | `vivid` | `minimal`.
    pub diff_line_tone: DiffLineTone,
    pub auto_check_updates: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            language: "system".into(),
            font_size: 13,
            collapse_min_lines: 8,
            exclude_names: vec![".git".into(), "node_modules".into()],
            file_filter: FileFilter::default(),
            file_patterns: None,
            file_view_mode: FileViewMode::default(),
            folder_statuses: Vec::new(),
            folder_files_only: false,
            compare_contents: true,
            ignore_whitespace: false,
            ignore_case: false,
            ignore_blank_lines: false,
            show_whitespace: false,
            syntax_highlight: true,
            missing_lines_display: MissingLinesDisplay::default(),
            diff_line_tone: DiffLineTone::default(),
            auto_check_updates: true,
        }
    }
}

impl Settings {
    /// Builds settings from arbitrary JSON, replacing invalid or out-of-range fields with
    /// defaults. The flag is true when anything had to be replaced.
    fn from_value(v: &Value) -> (Self, bool) {
        let mut out = Settings::default();
        let Some(obj) = v.as_object() else {
            return (out, true);
        };
        let mut lossy = false;
        let mut take = |key: &str, apply: &mut dyn FnMut(&Value) -> bool| {
            if let Some(val) = obj.get(key) {
                if !apply(val) {
                    lossy = true;
                }
            }
        };
        take("theme", &mut |v| match v.as_str() {
            Some(s @ ("system" | "light" | "dark")) => {
                out.theme = s.into();
                true
            }
            _ => false,
        });
        take("language", &mut |v| match v.as_str() {
            Some(s @ ("system" | "ko" | "en")) => {
                out.language = s.into();
                true
            }
            _ => false,
        });
        take("fontSize", &mut |v| match v.as_u64() {
            Some(n) if (FONT_SIZE_RANGE.0 as u64..=FONT_SIZE_RANGE.1 as u64).contains(&n) => {
                out.font_size = n as u32;
                true
            }
            _ => false,
        });
        take("collapseMinLines", &mut |v| match v.as_u64() {
            Some(n) if (COLLAPSE_RANGE.0 as u64..=COLLAPSE_RANGE.1 as u64).contains(&n) => {
                out.collapse_min_lines = n as u32;
                true
            }
            _ => false,
        });
        take(
            "excludeNames",
            &mut |v| match serde_json::from_value::<Vec<String>>(v.clone()) {
                Ok(list) => {
                    out.exclude_names = list
                        .into_iter()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                    true
                }
                Err(_) => false,
            },
        );
        take("fileFilter", &mut |v| match FileFilter::deserialize(v) {
            Ok(filter) => {
                out.file_filter = filter;
                true
            }
            Err(_) => false,
        });
        take("filePatterns", &mut |v| match v {
            Value::Null => {
                out.file_patterns = None;
                true
            }
            Value::String(patterns) => {
                out.file_patterns = Some(patterns.clone());
                true
            }
            _ => false,
        });
        take(
            "fileViewMode",
            &mut |v| match FileViewMode::deserialize(v) {
                Ok(mode) => {
                    out.file_view_mode = mode;
                    true
                }
                Err(_) => false,
            },
        );
        take(
            "folderStatuses",
            &mut |v| match Vec::<EntryStatus>::deserialize(v) {
                Ok(statuses) => {
                    out.folder_statuses = statuses;
                    true
                }
                Err(_) => false,
            },
        );
        take("compareContents", &mut |v| match v.as_bool() {
            Some(b) => {
                out.compare_contents = b;
                true
            }
            None => false,
        });
        take("ignoreWhitespace", &mut |v| match v.as_bool() {
            Some(b) => {
                out.ignore_whitespace = b;
                true
            }
            None => false,
        });
        take("ignoreCase", &mut |v| match v.as_bool() {
            Some(b) => {
                out.ignore_case = b;
                true
            }
            None => false,
        });
        take("ignoreBlankLines", &mut |v| match v.as_bool() {
            Some(b) => {
                out.ignore_blank_lines = b;
                true
            }
            None => false,
        });
        take("showWhitespace", &mut |v| match v.as_bool() {
            Some(b) => {
                out.show_whitespace = b;
                true
            }
            None => false,
        });
        take("syntaxHighlight", &mut |v| match v.as_bool() {
            Some(b) => {
                out.syntax_highlight = b;
                true
            }
            None => false,
        });
        take(
            "missingLinesDisplay",
            &mut |v| match MissingLinesDisplay::deserialize(v) {
                Ok(display) => {
                    out.missing_lines_display = display;
                    true
                }
                Err(_) => false,
            },
        );
        take(
            "diffLineTone",
            &mut |v| match DiffLineTone::deserialize(v) {
                Ok(tone) => {
                    out.diff_line_tone = tone;
                    true
                }
                Err(_) => false,
            },
        );
        take("autoCheckUpdates", &mut |v| match v.as_bool() {
            Some(b) => {
                out.auto_check_updates = b;
                true
            }
            None => false,
        });
        take("folderFilesOnly", &mut |v| match v.as_bool() {
            Some(b) => {
                out.folder_files_only = b;
                true
            }
            None => false,
        });

        // Older versions saved the Differences only preset with Pending included.
        let legacy_differences = [
            EntryStatus::Different,
            EntryStatus::LeftOnly,
            EntryStatus::RightOnly,
            EntryStatus::TypeMismatch,
            EntryStatus::Error,
            EntryStatus::Pending,
        ];
        if !obj.contains_key("folderFilesOnly")
            && out.folder_statuses.len() == legacy_differences.len()
            && legacy_differences
                .iter()
                .all(|status| out.folder_statuses.contains(status))
        {
            out.folder_statuses
                .retain(|status| *status != EntryStatus::Pending);
        }
        (out, lossy)
    }

    /// Clamps values coming from the UI so a bad call cannot write an unusable file.
    pub fn sanitized(mut self) -> Self {
        let d = Settings::default();
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            self.theme = d.theme;
        }
        if !matches!(self.language.as_str(), "system" | "ko" | "en") {
            self.language = d.language;
        }
        self.font_size = self.font_size.clamp(FONT_SIZE_RANGE.0, FONT_SIZE_RANGE.1);
        self.collapse_min_lines = self
            .collapse_min_lines
            .clamp(COLLAPSE_RANGE.0, COLLAPSE_RANGE.1);
        self.exclude_names.retain(|s| !s.trim().is_empty());
        self
    }
}

/// Per-user data folder: `%APPDATA%\Naran` on Windows, `~/Library/Application Support/Naran` on
/// macOS, `$XDG_CONFIG_HOME/naran` (else `~/.config/naran`) elsewhere. Falls back to the temp
/// folder if the base variable is missing.
pub fn data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("Naran")
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME")
            .filter(|h| !h.is_empty())
            .map(|h| PathBuf::from(h).join("Library").join("Application Support"))
            .unwrap_or_else(std::env::temp_dir)
            .join("Naran")
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .filter(|h| !h.is_empty())
                    .map(|h| PathBuf::from(h).join(".config"))
            })
            .unwrap_or_else(std::env::temp_dir)
            .join("naran")
    }
}

fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}

pub fn load() -> Settings {
    load_from(&settings_path())
}

pub fn update(patch: Map<String, Value>) -> Result<Settings, Error> {
    update_at(&settings_path(), patch)
}

fn update_at(path: &Path, patch: Map<String, Value>) -> Result<Settings, Error> {
    let _lock = lock_settings(path)?;
    let mut value = serde_json::to_value(load_from(path)).expect("settings serialize");
    value
        .as_object_mut()
        .expect("settings object")
        .extend(patch);
    let settings: Settings = serde_json::from_value(value).map_err(|e| Error::Io {
        path: path.to_path_buf(),
        source: std::io::Error::new(std::io::ErrorKind::InvalidData, e),
    })?;
    let settings = settings.sanitized();
    save_to(path, &settings)?;
    Ok(settings)
}

fn lock_settings(path: &Path) -> Result<std::fs::File, Error> {
    lock_beside(path, "settings.lock")
}

/// Takes an exclusive cross-process lock on `lock_name`, a file next to `path` (waits up to 2 s).
/// The lock is released when the returned file is dropped.
pub fn lock_beside(path: &Path, lock_name: &str) -> Result<std::fs::File, Error> {
    use std::time::{Duration, Instant};

    let lock_path = path.with_file_name(lock_name);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|source| Error::Io {
            path: dir.to_path_buf(),
            source,
        })?;
    }
    // A separate file keeps the lock valid while settings.json is atomically replaced.
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;

        options.share_mode(0);
    }
    loop {
        #[cfg(windows)]
        let attempt = {
            const ERROR_SHARING_VIOLATION: i32 = 32;
            options
                .open(&lock_path)
                .map_err(|e| (e.raw_os_error() == Some(ERROR_SHARING_VIOLATION), e))
        };
        #[cfg(unix)]
        let attempt = options
            .open(&lock_path)
            .map_err(|e| (false, e))
            .and_then(|file| match file.try_lock() {
                Ok(()) => Ok(file),
                Err(std::fs::TryLockError::WouldBlock) => {
                    Err((true, std::io::ErrorKind::WouldBlock.into()))
                }
                Err(std::fs::TryLockError::Error(e)) => Err((false, e)),
            });
        match attempt {
            Ok(file) => return Ok(file),
            Err((true, _)) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err((_, source)) => {
                return Err(Error::Io {
                    path: lock_path,
                    source,
                })
            }
        }
    }
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".bak");
    path.with_file_name(name)
}

fn load_from(path: &Path) -> Settings {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Settings::default(); // missing or unreadable: defaults, nothing to preserve
    };
    let parsed = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'));
    let (settings, lossy) = match &parsed {
        Ok(v) => Settings::from_value(v),
        Err(_) => (Settings::default(), true),
    };
    if lossy {
        // The next save overwrites the file; keep what the user had for manual recovery.
        let _ = std::fs::copy(path, backup_path(path));
    }
    settings
}

fn save_to(path: &Path, settings: &Settings) -> Result<(), Error> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::Io {
            path: dir.to_path_buf(),
            source: e,
        })?;
    }
    let json = serde_json::to_vec_pretty(settings).expect("settings serialize");
    naran_core::io::write_atomic(path, &json)
}

#[cfg(any(windows, test))]
fn legacy_virtualized_data_dirs(local_app_data: &Path) -> Vec<PathBuf> {
    let packages_dir = local_app_data.join("Packages");
    let Ok(entries) = std::fs::read_dir(&packages_dir) else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name
            .get(..6)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("Naran_"))
        {
            continue;
        }
        let candidate = path.join("LocalCache").join("Roaming").join("Naran");
        if candidate.is_dir() {
            dirs.push(candidate);
        }
    }
    dirs.sort();
    dirs
}

/// Detects whether writes to `real_dir` are still transparently redirected into `legacy_dir`
/// (which happens if the running process is still virtualized by an older MSIX package).
#[cfg(any(windows, test))]
fn is_virtualized_pair(legacy_dir: &Path, real_dir: &Path) -> bool {
    if std::fs::create_dir_all(real_dir).is_err() {
        return true;
    }
    let probe_name = format!(".naran-vfs-probe-{}", std::process::id());
    let probe_path = real_dir.join(&probe_name);
    if std::fs::write(&probe_path, b"").is_err() {
        return true;
    }
    let redirected = legacy_dir.join(&probe_name).exists();
    let _ = std::fs::remove_file(&probe_path);
    redirected
}

#[cfg(any(windows, test))]
fn rename_migrated(path: &Path) {
    let Some(mut name) = path.file_name().map(|n| n.to_os_string()) else {
        return;
    };
    name.push(".migrated");
    let target = path.with_file_name(name);
    let _ = std::fs::remove_file(&target);
    let _ = std::fs::rename(path, target);
}

#[cfg(any(windows, test))]
fn migrate_newer_json(legacy_path: &Path, real_path: &Path) {
    if !legacy_path.is_file() {
        return;
    }
    let Ok(bytes) = std::fs::read(legacy_path) else {
        return;
    };
    let Ok(text) = std::str::from_utf8(&bytes) else {
        return;
    };
    if serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).is_err() {
        return;
    }
    let should_copy = if !real_path.exists() {
        true
    } else {
        match (
            std::fs::metadata(legacy_path).and_then(|m| m.modified()),
            std::fs::metadata(real_path).and_then(|m| m.modified()),
        ) {
            (Ok(lm), Ok(rm)) => lm > rm,
            _ => false,
        }
    };
    if should_copy {
        if let Some(dir) = real_path.parent() {
            if std::fs::create_dir_all(dir).is_err() {
                return;
            }
        }
        if naran_core::io::write_atomic(real_path, &bytes).is_err() {
            return;
        }
    }
    rename_migrated(legacy_path);
}

#[cfg(any(windows, test))]
fn migrate_virtualized_dir(legacy_dir: &Path, real_dir: &Path) {
    if legacy_dir == real_dir || !legacy_dir.is_dir() {
        return;
    }
    let files = ["settings.json", "recent.json", "window-state.json"];
    if !files.iter().any(|name| legacy_dir.join(name).is_file()) {
        return;
    }
    if is_virtualized_pair(legacy_dir, real_dir) {
        return;
    }
    let _lock = lock_beside(&real_dir.join("settings.json"), "settings.lock").ok();
    migrate_newer_json(
        &legacy_dir.join("settings.json"),
        &real_dir.join("settings.json"),
    );
    migrate_newer_json(
        &legacy_dir.join("window-state.json"),
        &real_dir.join("window-state.json"),
    );
    let legacy_recent = legacy_dir.join("recent.json");
    if crate::recent::merge_from(&legacy_recent, &real_dir.join("recent.json")).is_ok_and(|did| did)
    {
        rename_migrated(&legacy_recent);
    }
}

/// Performs a one-time idempotent migration from any legacy MSIX virtualized
/// `%LOCALAPPDATA%\Packages\Naran_*\LocalCache\Roaming\Naran` folder into `%APPDATA%\Naran`.
pub fn migrate_legacy_virtualized_data() {
    #[cfg(windows)]
    {
        let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty())
        else {
            return;
        };
        let real_dir = data_dir();
        for legacy_dir in legacy_virtualized_data_dirs(&PathBuf::from(local_app_data)) {
            migrate_virtualized_dir(&legacy_dir, &real_dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_json_fills_defaults() {
        let (s, lossy) = Settings::from_value(&serde_json::json!({"theme": "dark"}));
        assert_eq!(s.theme, "dark");
        assert_eq!(s.collapse_min_lines, 8);
        assert_eq!(s.file_filter, FileFilter::All);
        assert_eq!(s.file_view_mode, FileViewMode::Split);
        assert!(!s.folder_files_only);
        assert!(!lossy);
    }

    #[test]
    fn compare_options_default_off_and_round_trip() {
        let (s, lossy) = Settings::from_value(&serde_json::json!({"theme": "dark"}));
        assert!(!lossy);
        assert!(!s.ignore_whitespace && !s.ignore_case && !s.ignore_blank_lines);
        assert!(!s.show_whitespace);
        assert!(s.syntax_highlight);
        let (s, lossy) = Settings::from_value(&serde_json::json!({
            "ignoreWhitespace": true, "ignoreCase": true, "ignoreBlankLines": "yes"
        }));
        assert!(lossy);
        assert!(s.ignore_whitespace && s.ignore_case);
        assert!(!s.ignore_blank_lines);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let saved = Settings {
            ignore_blank_lines: true,
            ..Settings::default()
        };
        save_to(&path, &saved).unwrap();
        assert_eq!(load_from(&path), saved);
    }

    #[test]
    fn syntax_highlight_round_trip_and_wrong_type() {
        let (s, lossy) = Settings::from_value(&serde_json::json!({"syntaxHighlight": false}));
        assert!(!lossy);
        assert!(!s.syntax_highlight);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"syntaxHighlight": "off"}));
        assert!(lossy);
        assert!(s.syntax_highlight);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let saved = Settings {
            syntax_highlight: false,
            ..Settings::default()
        };
        save_to(&path, &saved).unwrap();
        assert_eq!(load_from(&path), saved);
    }

    #[test]
    fn missing_lines_display_round_trip_and_wrong_type() {
        assert_eq!(
            Settings::default().missing_lines_display,
            MissingLinesDisplay::Label
        );
        let (s, lossy) = Settings::from_value(&serde_json::json!({"missingLinesDisplay": "none"}));
        assert!(!lossy);
        assert_eq!(s.missing_lines_display, MissingLinesDisplay::None);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"missingLinesDisplay": "box"}));
        assert!(!lossy);
        assert_eq!(s.missing_lines_display, MissingLinesDisplay::Box);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"missingLinesDisplay": "off"}));
        assert!(lossy);
        assert_eq!(s.missing_lines_display, MissingLinesDisplay::Label);

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let saved = Settings {
            missing_lines_display: MissingLinesDisplay::Box,
            ..Settings::default()
        };
        save_to(&path, &saved).unwrap();
        assert_eq!(load_from(&path), saved);
    }

    #[test]
    fn diff_line_tone_round_trip_and_wrong_type() {
        assert_eq!(Settings::default().diff_line_tone, DiffLineTone::Soft);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"diffLineTone": "vivid"}));
        assert!(!lossy);
        assert_eq!(s.diff_line_tone, DiffLineTone::Vivid);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"diffLineTone": "minimal"}));
        assert!(!lossy);
        assert_eq!(s.diff_line_tone, DiffLineTone::Minimal);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"diffLineTone": "loud"}));
        assert!(lossy);
        assert_eq!(s.diff_line_tone, DiffLineTone::Soft);

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let saved = Settings {
            diff_line_tone: DiffLineTone::Minimal,
            ..Settings::default()
        };
        save_to(&path, &saved).unwrap();
        assert_eq!(load_from(&path), saved);
    }

    #[test]
    fn legacy_differences_filter_excludes_pending() {
        let mut saved = serde_json::json!({
            "folderStatuses": ["different", "leftOnly", "rightOnly", "typeMismatch", "error", "pending"]
        });
        let (legacy, lossy) = Settings::from_value(&saved);
        assert!(!lossy);
        assert_eq!(legacy.folder_statuses.len(), 5);
        assert!(!legacy.folder_statuses.contains(&EntryStatus::Pending));

        saved["folderFilesOnly"] = Value::Bool(true);
        let (current, lossy) = Settings::from_value(&saved);
        assert!(!lossy);
        assert!(current.folder_files_only);
        assert!(current.folder_statuses.contains(&EntryStatus::Pending));
    }

    #[test]
    fn update_preference_round_trips_and_defaults_on_invalid_input() {
        let (s, lossy) = Settings::from_value(&serde_json::json!({"autoCheckUpdates": false}));
        assert!(!lossy);
        assert!(!s.auto_check_updates);
        let (s, lossy) = Settings::from_value(&serde_json::json!({"autoCheckUpdates": "no"}));
        assert!(lossy);
        assert!(s.auto_check_updates);
    }

    #[test]
    fn one_bad_field_keeps_the_others() {
        let (s, lossy) = Settings::from_value(&serde_json::json!({
            "theme": "dark", "fontSize": "huge", "collapseMinLines": 20, "language": "xx",
            "fileFilter": "unknown", "fileViewMode": "unknown"
        }));
        assert!(lossy);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.collapse_min_lines, 20);
        assert_eq!(s.font_size, 13);
        assert_eq!(s.language, "system");
        assert_eq!(s.file_filter, FileFilter::All);
        assert_eq!(s.file_view_mode, FileViewMode::Split);
    }

    #[test]
    fn out_of_range_values_are_replaced() {
        let (s, lossy) =
            Settings::from_value(&serde_json::json!({"fontSize": 4000, "collapseMinLines": 0}));
        assert!(lossy);
        assert_eq!(s.font_size, 13);
        assert_eq!(s.collapse_min_lines, 8);
    }

    #[test]
    fn corrupt_file_is_backed_up_and_defaults_are_used() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        std::fs::write(&p, "{ not json").unwrap();
        assert_eq!(load_from(&p), Settings::default());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("settings.json.bak")).unwrap(),
            "{ not json"
        );
    }

    #[test]
    fn legacy_filter_and_custom_patterns_round_trip() {
        let (legacy, lossy) = Settings::from_value(&serde_json::json!({"fileFilter": "cpp"}));
        assert!(!lossy);
        assert_eq!(legacy.file_filter, FileFilter::Cpp);
        assert_eq!(legacy.file_patterns, None);
        let (custom, lossy) = Settings::from_value(
            &serde_json::json!({"fileFilter": "cpp", "filePatterns": "*.cs; CMakeLists.txt"}),
        );
        assert!(!lossy);
        assert_eq!(
            custom.file_patterns.as_deref(),
            Some("*.cs; CMakeLists.txt")
        );
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        save_to(&path, &custom).unwrap();
        assert_eq!(load_from(&path), custom);
    }

    #[test]
    fn round_trip_and_bom() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("sub").join("settings.json");
        let s = Settings {
            theme: "light".into(),
            compare_contents: false,
            file_filter: FileFilter::Mfc,
            file_view_mode: FileViewMode::Unified,
            folder_statuses: vec![EntryStatus::Different, EntryStatus::LeftOnly],
            folder_files_only: true,
            ..Settings::default()
        };
        save_to(&p, &s).unwrap();
        assert_eq!(load_from(&p), s);
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend(std::fs::read(&p).unwrap());
        std::fs::write(&p, bytes).unwrap();
        assert_eq!(load_from(&p), s);
        assert!(!dir.path().join("sub").join("settings.json.bak").exists());
    }

    #[test]
    fn concurrent_updates_merge_with_settings_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let patch = |key: &str, value: &str| Map::from_iter([(key.into(), Value::from(value))]);
        std::thread::scope(|scope| {
            scope.spawn(|| update_at(&path, patch("fileFilter", "mfc")).unwrap());
            update_at(&path, patch("fileViewMode", "unified")).unwrap();
        });
        let settings = load_from(&path);
        assert_eq!(settings.file_filter, FileFilter::Mfc);
        assert_eq!(settings.file_view_mode, FileViewMode::Unified);
    }

    #[test]
    fn sanitized_clamps_ui_values() {
        let s = Settings {
            font_size: 500,
            collapse_min_lines: 1,
            theme: "pink".into(),
            ..Settings::default()
        }
        .sanitized();
        assert_eq!((s.font_size, s.collapse_min_lines), (28, 3));
        assert_eq!(s.theme, "system");
    }

    #[test]
    fn legacy_virtualized_data_dirs_finds_matching_naran_packages() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path();
        let matching = local
            .join("Packages")
            .join("Naran_xd0j7fpkpfdkw")
            .join("LocalCache")
            .join("Roaming")
            .join("Naran");
        let lower_matching = local
            .join("Packages")
            .join("naran_other")
            .join("LocalCache")
            .join("Roaming")
            .join("Naran");
        let unrelated = local
            .join("Packages")
            .join("OtherApp_123")
            .join("LocalCache")
            .join("Roaming")
            .join("Naran");
        let missing_inner = local.join("Packages").join("Naran_empty");
        std::fs::create_dir_all(&matching).unwrap();
        std::fs::create_dir_all(&lower_matching).unwrap();
        std::fs::create_dir_all(&unrelated).unwrap();
        std::fs::create_dir_all(&missing_inner).unwrap();

        let mut expected = vec![matching, lower_matching];
        expected.sort();
        assert_eq!(legacy_virtualized_data_dirs(local), expected);
    }

    #[test]
    fn migrate_virtualized_dir_copies_when_missing_or_newer_and_renames_legacy() {
        use std::time::{Duration, SystemTime};

        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("legacy");
        let real = dir.path().join("real");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&real).unwrap();

        let now = SystemTime::now();
        let older = now - Duration::from_secs(120);
        let newer = now - Duration::from_secs(10);

        let set_mtime = |path: &Path, time: SystemTime| {
            let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
            file.set_modified(time).unwrap();
        };

        // Case 1: legacy settings.json is newer than real -> copied; window-state.json missing in real -> copied;
        // real recent.json & legacy recent.json -> merged.
        let legacy_settings = legacy.join("settings.json");
        let real_settings = real.join("settings.json");
        std::fs::write(
            &real_settings,
            r#"{"theme":"light","missingLinesDisplay":"label"}"#,
        )
        .unwrap();
        set_mtime(&real_settings, older);
        std::fs::write(
            &legacy_settings,
            r#"{"theme":"dark","missingLinesDisplay":"none"}"#,
        )
        .unwrap();
        set_mtime(&legacy_settings, newer);

        let legacy_win = legacy.join("window-state.json");
        let real_win = real.join("window-state.json");
        std::fs::write(
            &legacy_win,
            r#"{"x":10,"y":20,"width":1000,"height":700,"maximized":false}"#,
        )
        .unwrap();

        let legacy_recent = legacy.join("recent.json");
        let real_recent = real.join("recent.json");
        std::fs::write(
            &real_recent,
            r#"{"version":1,"entries":[{"kind":"file","left":"r1","right":"r2","openedMs":10}]}"#,
        )
        .unwrap();
        std::fs::write(
            &legacy_recent,
            r#"{"version":1,"entries":[{"kind":"file","left":"l1","right":"l2","openedMs":30}]}"#,
        )
        .unwrap();

        migrate_virtualized_dir(&legacy, &real);

        let loaded = load_from(&real_settings);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.missing_lines_display, MissingLinesDisplay::None);
        assert!(real_win.is_file());
        assert!(!legacy_settings.exists());
        assert!(legacy.join("settings.json.migrated").is_file());
        assert!(!legacy_win.exists());
        assert!(legacy.join("window-state.json.migrated").is_file());
        assert!(!legacy_recent.exists());
        assert!(legacy.join("recent.json.migrated").is_file());

        let merged_recent = std::fs::read_to_string(&real_recent).unwrap();
        assert!(merged_recent.contains("l1") && merged_recent.contains("r1"));

        // Case 2: older legacy settings.json does NOT overwrite newer real settings.json, yet still marks migrated.
        std::fs::write(
            &real_settings,
            r#"{"theme":"dark","diffLineTone":"minimal"}"#,
        )
        .unwrap();
        set_mtime(&real_settings, newer);
        std::fs::write(
            &legacy_settings,
            r#"{"theme":"light","diffLineTone":"vivid"}"#,
        )
        .unwrap();
        set_mtime(&legacy_settings, older);

        migrate_virtualized_dir(&legacy, &real);
        let after = load_from(&real_settings);
        assert_eq!(after.theme, "dark");
        assert_eq!(after.diff_line_tone, DiffLineTone::Minimal);
        assert!(!legacy_settings.exists());
        assert!(legacy.join("settings.json.migrated").is_file());

        // Case 3: calling again is a no-op.
        migrate_virtualized_dir(&legacy, &real);
        assert_eq!(load_from(&real_settings).theme, "dark");
    }

    #[test]
    fn migrate_virtualized_dir_skips_corrupt_legacy_json() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("legacy");
        let real = dir.path().join("real");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&real).unwrap();

        let real_settings = real.join("settings.json");
        std::fs::write(&real_settings, r#"{"theme":"dark"}"#).unwrap();
        let legacy_settings = legacy.join("settings.json");
        std::fs::write(&legacy_settings, "{not json").unwrap();

        migrate_virtualized_dir(&legacy, &real);

        assert_eq!(load_from(&real_settings).theme, "dark");
        assert!(legacy_settings.is_file());
        assert!(!legacy.join("settings.json.migrated").exists());
    }
}
