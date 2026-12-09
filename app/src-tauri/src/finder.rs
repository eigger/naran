//! macOS Finder integration: one Automator Quick Action that runs `naran --finder <paths...>`.
//!
//! Finder has no "compare these two" verb without a signed Finder Sync extension, so the Quick
//! Action works like the Windows shell menu: picking one item remembers it as the "left" side
//! (24 hours, cleared after a comparison); running the action on another item compares them.
//! The decision logic and the workflow rendering are platform independent (and unit tested
//! everywhere); only the launch mode, notifications and file installation are macOS only.

// Most items are only reachable from the macOS code paths.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::ffi::OsString;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// A remembered "left" item is ignored after this many seconds.
const MAX_AGE_SECS: u64 = 24 * 60 * 60;
const STATE_FILE: &str = "finder-left.json";
const FINDER_FLAG: &str = "--finder";
const NAME_KO: &str = "Naran으로 비교";
const NAME_EN: &str = "Compare with Naran";
const LEFT_SELECTED_KO: &str =
    "왼쪽으로 선택했습니다: {name}. 다른 항목에서 다시 실행하면 비교합니다.";
const LEFT_SELECTED_EN: &str =
    "Selected as left: {name}. Run the action again on another item to compare.";
const INVALID_KO: &str = "파일 2개 또는 폴더 2개를 선택하세요. 종류가 다르면 비교할 수 없습니다.";
const INVALID_EN: &str = "Select two files or two folders. Different kinds cannot be compared.";
const INFO_PLIST: &str = include_str!("../resources/finder/Info.plist.tmpl");
const DOCUMENT_WFLOW: &str = include_str!("../resources/finder/document.wflow.tmpl");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Ko,
    En,
}

impl Lang {
    fn menu_name(self) -> &'static str {
        match self {
            Lang::Ko => NAME_KO,
            Lang::En => NAME_EN,
        }
    }

    fn other(self) -> Lang {
        match self {
            Lang::Ko => Lang::En,
            Lang::En => Lang::Ko,
        }
    }

    fn left_selected(self, name: &str) -> String {
        let template = match self {
            Lang::Ko => LEFT_SELECTED_KO,
            Lang::En => LEFT_SELECTED_EN,
        };
        template.replace("{name}", name)
    }

    fn invalid(self) -> &'static str {
        match self {
            Lang::Ko => INVALID_KO,
            Lang::En => INVALID_EN,
        }
    }

    fn launch_failed(self) -> &'static str {
        match self {
            Lang::Ko => "Naran을 시작하지 못했습니다.",
            Lang::En => "Could not start Naran.",
        }
    }
}

/// Picks the message language: an explicit setting wins, else Korean if the system language
/// starts with "ko".
pub fn pick_lang(setting: &str, system: &str) -> Lang {
    match setting {
        "ko" => Lang::Ko,
        "en" => Lang::En,
        _ => {
            if system.trim().to_ascii_lowercase().starts_with("ko") {
                Lang::Ko
            } else {
                Lang::En
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    File,
    Folder,
}

/// The remembered left item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub path: String,
    /// Unix timestamp in seconds.
    pub saved_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Open a comparison (and clear the remembered left item).
    Compare { left: String, right: String },
    /// Remember this item as the left side.
    StoreLeft(String),
    /// The item is already the remembered left side.
    AlreadyLeft(String),
    /// Wrong number of items or mixed kinds.
    Invalid,
}

/// Decides what to do with the paths Finder passed in. Pure: `now` and `kind_of` are injected.
pub fn decide(
    paths: &[String],
    pending: Option<&Pending>,
    now: u64,
    kind_of: &dyn Fn(&str) -> Option<Kind>,
) -> Action {
    match paths {
        [left, right] => match (kind_of(left), kind_of(right)) {
            (Some(a), Some(b)) if a == b => Action::Compare {
                left: left.clone(),
                right: right.clone(),
            },
            _ => Action::Invalid,
        },
        [only] => {
            let Some(kind) = kind_of(only) else {
                return Action::Invalid;
            };
            let valid = pending.filter(|p| {
                now.saturating_sub(p.saved_at) <= MAX_AGE_SECS && kind_of(&p.path) == Some(kind)
            });
            match valid {
                Some(p) if p.path == *only => Action::AlreadyLeft(only.clone()),
                Some(p) => Action::Compare {
                    left: p.path.clone(),
                    right: only.clone(),
                },
                None => Action::StoreLeft(only.clone()),
            }
        }
        _ => Action::Invalid,
    }
}

fn load_pending(path: &Path) -> Option<Pending> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

fn save_pending(path: &Path, pending: &Pending) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string(pending).map_err(std::io::Error::other)?;
    std::fs::write(path, json)
}

fn clear_pending(path: &Path) {
    let _ = std::fs::remove_file(path);
}

fn kind_of_path(path: &str) -> Option<Kind> {
    let meta = std::fs::metadata(path).ok()?;
    Some(if meta.is_dir() {
        Kind::Folder
    } else {
        Kind::File
    })
}

fn state_path() -> std::path::PathBuf {
    crate::settings::data_dir().join(STATE_FILE)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

// ---- workflow rendering ----

/// Quotes `s` for a POSIX shell as a single word.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// The shell script stored in the workflow: the app binary with the selected items as arguments.
fn command_string(exe: &str) -> String {
    format!("{} {FINDER_FLAG} \"$@\"", shell_quote(exe))
}

fn render_info_plist(menu_name: &str) -> String {
    INFO_PLIST.replace("@MENU_NAME@", &xml_escape(menu_name))
}

fn render_document_wflow(exe: &str) -> String {
    DOCUMENT_WFLOW.replace("@COMMAND@", &xml_escape(&command_string(exe)))
}

// ---- install / uninstall (macOS only) ----

#[cfg(target_os = "macos")]
fn services_dir() -> Result<std::path::PathBuf, String> {
    let home = std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "HOME is not set".to_string())?;
    Ok(std::path::PathBuf::from(home).join("Library/Services"))
}

#[cfg(target_os = "macos")]
fn workflow_dir(lang: Lang) -> Result<std::path::PathBuf, String> {
    Ok(services_dir()?.join(format!("{}.workflow", lang.menu_name())))
}

#[cfg(target_os = "macos")]
fn current_exe_str() -> Result<String, String> {
    std::env::current_exe()
        .map_err(|e| e.to_string())?
        .into_os_string()
        .into_string()
        .map_err(|_| "the app path is not valid UTF-8".to_string())
}

#[cfg(target_os = "macos")]
fn flush_services() {
    // Makes Finder pick up the change without a logout. Failure only delays the menu entry.
    let _ = std::process::Command::new("/System/Library/CoreServices/pbs")
        .arg("-flush")
        .output();
}

/// True when a Quick Action pointing at this very binary is installed.
#[cfg(target_os = "macos")]
pub fn status() -> Result<bool, String> {
    let exe = current_exe_str()?;
    let expected = xml_escape(&command_string(&exe));
    for lang in [Lang::Ko, Lang::En] {
        let wflow = workflow_dir(lang)?.join("Contents/document.wflow");
        if std::fs::read_to_string(wflow).is_ok_and(|t| t.contains(&expected)) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(target_os = "macos")]
pub fn install(language: &str) -> Result<(), String> {
    let system = system_language();
    let lang = pick_lang(language, &system);
    let exe = current_exe_str()?;
    let _ = std::fs::remove_dir_all(workflow_dir(lang.other())?);
    let dir = workflow_dir(lang)?;
    let _ = std::fs::remove_dir_all(&dir);
    let contents = dir.join("Contents");
    std::fs::create_dir_all(&contents).map_err(|e| e.to_string())?;
    std::fs::write(
        contents.join("Info.plist"),
        render_info_plist(lang.menu_name()),
    )
    .map_err(|e| e.to_string())?;
    std::fs::write(contents.join("document.wflow"), render_document_wflow(&exe))
        .map_err(|e| e.to_string())?;
    flush_services();
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn uninstall() -> Result<(), String> {
    for lang in [Lang::Ko, Lang::En] {
        let dir = workflow_dir(lang)?;
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
    }
    flush_services();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn status() -> Result<bool, String> {
    Err("unsupported".into())
}

#[cfg(not(target_os = "macos"))]
pub fn install(_language: &str) -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(not(target_os = "macos"))]
pub fn uninstall() -> Result<(), String> {
    Err("unsupported".into())
}

// ---- `--finder` launch mode ----

/// Handles `naran --finder <paths...>`. Returns true when the arguments were a Finder request
/// and the process should exit; false for any other launch. A comparison is started as a separate
/// detached `naran compare <left> <right>` process.
pub fn run(args: &[OsString]) -> bool {
    if args.get(1).and_then(|a| a.to_str()) != Some(FINDER_FLAG) {
        return false;
    }
    #[cfg(target_os = "macos")]
    run_macos(&args[2..]);
    #[cfg(not(target_os = "macos"))]
    eprintln!("{FINDER_FLAG} is only supported on macOS");
    true
}

#[cfg(target_os = "macos")]
fn system_language() -> String {
    if let Some(lang) = std::env::var("LANG").ok().filter(|l| !l.is_empty()) {
        return lang;
    }
    // Automator does not export LANG; ask the system for the preferred language list.
    let output = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleLanguages"])
        .output();
    match output {
        Ok(out) => String::from_utf8_lossy(&out.stdout)
            .trim_start_matches(|c: char| c == '(' || c == '"' || c.is_whitespace())
            .to_string(),
        Err(_) => String::new(),
    }
}

#[cfg(target_os = "macos")]
fn notify(message: &str) {
    // The message is passed as an argument so it never needs AppleScript escaping.
    let _ = std::process::Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "display notification (item 1 of argv) with title \"Naran\"",
            "-e",
            "end run",
            message,
        ])
        .output();
}

#[cfg(target_os = "macos")]
fn run_macos(raw: &[OsString]) {
    let lang = pick_lang(&crate::settings::load().language, &system_language());
    let paths: Option<Vec<String>> = raw.iter().map(|a| a.to_str().map(str::to_owned)).collect();
    let Some(paths) = paths else {
        notify(lang.invalid());
        return;
    };
    let state = state_path();
    let pending = load_pending(&state);
    match decide(&paths, pending.as_ref(), now_secs(), &kind_of_path) {
        Action::Compare { left, right } => {
            clear_pending(&state);
            launch_compare(&left, &right, lang);
        }
        Action::StoreLeft(path) => {
            let entry = Pending {
                path: path.clone(),
                saved_at: now_secs(),
            };
            match save_pending(&state, &entry) {
                Ok(()) => notify(&lang.left_selected(&file_name(&path))),
                Err(e) => {
                    eprintln!("Could not store the left item: {e}");
                    notify(lang.launch_failed());
                }
            }
        }
        Action::AlreadyLeft(path) => notify(&lang.left_selected(&file_name(&path))),
        Action::Invalid => notify(lang.invalid()),
    }
}

/// Returns the `X.app` bundle that contains `exe` when it is `X.app/Contents/MacOS/<bin>`.
fn app_bundle_of(exe: &Path) -> Option<&Path> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is_layout = macos.file_name()? == "MacOS" && contents.file_name()? == "Contents";
    let is_app = bundle.extension().is_some_and(|e| e == "app");
    (is_layout && is_app).then_some(bundle)
}

/// Starts `naran compare <left> <right>` detached and returns immediately, so the Automator
/// action finishes. Inside an app bundle this goes through LaunchServices (`open -n`; the new
/// process forwards to a running instance via single-instance and exits); a development binary
/// is spawned directly in its own process group.
#[cfg(target_os = "macos")]
fn launch_compare(left: &str, right: &str, lang: Lang) {
    if let Err(e) = try_launch_compare(left, right) {
        eprintln!("Could not start Naran: {e}");
        notify(lang.launch_failed());
    }
}

#[cfg(target_os = "macos")]
fn try_launch_compare(left: &str, right: &str) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if let Some(bundle) = app_bundle_of(&exe) {
        let status = Command::new("open")
            .arg("-n")
            .arg("-a")
            .arg(bundle)
            .args(["--args", "compare", left, right])
            .status()
            .map_err(|e| e.to_string())?;
        return if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}"))
        };
    }
    Command::new(exe)
        .args(["compare", left, right])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000_000;

    fn s(v: &str) -> String {
        v.to_string()
    }

    /// Paths ending in `/` are folders, the rest are files, "gone" does not exist.
    fn kinds(p: &str) -> Option<Kind> {
        if p.contains("gone") {
            None
        } else if p.ends_with('/') {
            Some(Kind::Folder)
        } else {
            Some(Kind::File)
        }
    }

    fn pending(path: &str, age: u64) -> Pending {
        Pending {
            path: s(path),
            saved_at: NOW - age,
        }
    }

    fn go(paths: &[&str], pending: Option<&Pending>) -> Action {
        let paths: Vec<String> = paths.iter().map(|p| s(p)).collect();
        decide(&paths, pending, NOW, &kinds)
    }

    #[test]
    fn two_items_of_the_same_kind_compare() {
        assert_eq!(
            go(&["/a.txt", "/b.txt"], None),
            Action::Compare {
                left: s("/a.txt"),
                right: s("/b.txt")
            }
        );
        assert_eq!(
            go(&["/a/", "/b/"], Some(&pending("/old.txt", 5))),
            Action::Compare {
                left: s("/a/"),
                right: s("/b/")
            }
        );
    }

    #[test]
    fn mixed_missing_and_wrong_counts_are_invalid() {
        assert_eq!(go(&["/a.txt", "/b/"], None), Action::Invalid);
        assert_eq!(go(&["/a.txt", "/gone"], None), Action::Invalid);
        assert_eq!(go(&[], None), Action::Invalid);
        assert_eq!(go(&["/a", "/b", "/c"], None), Action::Invalid);
        assert_eq!(go(&["/gone"], None), Action::Invalid);
    }

    #[test]
    fn one_item_without_pending_is_stored() {
        assert_eq!(go(&["/a.txt"], None), Action::StoreLeft(s("/a.txt")));
    }

    #[test]
    fn one_item_with_valid_pending_compares() {
        assert_eq!(
            go(&["/b.txt"], Some(&pending("/a.txt", 60))),
            Action::Compare {
                left: s("/a.txt"),
                right: s("/b.txt")
            }
        );
        // Exactly at the limit is still valid.
        assert!(matches!(
            go(&["/b.txt"], Some(&pending("/a.txt", MAX_AGE_SECS))),
            Action::Compare { .. }
        ));
    }

    #[test]
    fn same_path_as_pending_only_renotifies() {
        assert_eq!(
            go(&["/a.txt"], Some(&pending("/a.txt", 60))),
            Action::AlreadyLeft(s("/a.txt"))
        );
    }

    #[test]
    fn expired_missing_or_different_kind_pending_is_replaced() {
        let expired = pending("/a.txt", MAX_AGE_SECS + 1);
        assert_eq!(
            go(&["/b.txt"], Some(&expired)),
            Action::StoreLeft(s("/b.txt"))
        );
        assert_eq!(
            go(&["/b.txt"], Some(&pending("/gone.txt", 5))),
            Action::StoreLeft(s("/b.txt"))
        );
        assert_eq!(
            go(&["/b/"], Some(&pending("/a.txt", 5))),
            Action::StoreLeft(s("/b/"))
        );
        // Same path but expired: stored again with a fresh timestamp.
        assert_eq!(
            go(&["/a.txt"], Some(&expired)),
            Action::StoreLeft(s("/a.txt"))
        );
    }

    #[test]
    fn pending_round_trips_and_tolerates_garbage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join(STATE_FILE);
        assert_eq!(load_pending(&path), None);
        let p = pending("/a.txt", 3);
        save_pending(&path, &p).unwrap();
        assert_eq!(load_pending(&path), Some(p));
        clear_pending(&path);
        assert_eq!(load_pending(&path), None);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load_pending(&path), None);
    }

    #[test]
    fn kind_lookup_uses_the_file_system() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("f.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(kind_of_path(file.to_str().unwrap()), Some(Kind::File));
        assert_eq!(
            kind_of_path(dir.path().to_str().unwrap()),
            Some(Kind::Folder)
        );
        let missing = dir.path().join("nope");
        assert_eq!(kind_of_path(missing.to_str().unwrap()), None);
    }

    #[test]
    fn language_follows_setting_then_system() {
        assert_eq!(pick_lang("ko", "en_US.UTF-8"), Lang::Ko);
        assert_eq!(pick_lang("en", "ko_KR.UTF-8"), Lang::En);
        assert_eq!(pick_lang("system", "ko_KR.UTF-8"), Lang::Ko);
        assert_eq!(pick_lang("system", "ko-KR"), Lang::Ko);
        assert_eq!(pick_lang("system", "en_US.UTF-8"), Lang::En);
        assert_eq!(pick_lang("system", ""), Lang::En);
    }

    #[test]
    fn shell_quoting_survives_spaces_and_quotes() {
        assert_eq!(shell_quote("/Apps/Naran"), "'/Apps/Naran'");
        assert_eq!(shell_quote("/a b/it's"), r"'/a b/it'\''s'");
    }

    #[test]
    fn workflow_templates_fill_placeholders_with_escaping() {
        let exe = "/Apps/A&B <x>/it's \"q\"/naran";
        let wflow = render_document_wflow(exe);
        assert!(!wflow.contains("@COMMAND@"));
        assert!(wflow.contains("&amp;B &lt;x&gt;"));
        assert!(wflow.contains("&quot;$@&quot;"));
        assert!(wflow.contains("--finder"));
        let info = render_info_plist("A&B");
        assert!(!info.contains("@MENU_NAME@"));
        assert!(info.contains("<string>A&amp;B</string>"));
        assert!(info.contains("com.apple.finder"));
    }

    #[test]
    fn bundle_detection_requires_the_app_layout() {
        let exe = Path::new("/Applications/Naran.app/Contents/MacOS/naran");
        assert_eq!(
            app_bundle_of(exe),
            Some(Path::new("/Applications/Naran.app"))
        );
        assert_eq!(app_bundle_of(Path::new("/repo/target/debug/naran")), None);
        assert_eq!(
            app_bundle_of(Path::new("/x/Naran.app/Contents/naran")),
            None
        );
        assert_eq!(
            app_bundle_of(Path::new("/x/Dir/Contents/MacOS/naran")),
            None
        );
        assert_eq!(app_bundle_of(Path::new("naran")), None);
    }

    #[test]
    fn run_ignores_other_launches() {
        assert!(!run(&[OsString::from("naran")]));
        assert!(!run(&[OsString::from("naran"), OsString::from("compare")]));
    }
}
