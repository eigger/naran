//! Recent comparisons stored in `recent.json` next to `settings.json` (local only).
//!
//! Entries are unique per (kind, left, right), newest first, capped at `MAX_ENTRIES`. Loading is
//! lenient: invalid entries are dropped. A file that is not valid UTF-8/JSON, or whose entries are
//! all invalid, is copied to `recent.json.bak` (once per distinct content) and treated as empty.
//! Any other read error (sharing violation, permission) is reported and the file is not touched.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use naran_core::Error;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::settings::{data_dir, lock_beside};

pub const MAX_ENTRIES: usize = 20;

/// Upper bound for the whole existence check of the list (slow network or sleeping drives).
const EXISTS_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecentKind {
    File,
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntry {
    pub kind: RecentKind,
    pub left: String,
    pub right: String,
    /// Last opened time, milliseconds since the Unix epoch.
    pub opened_ms: u64,
}

fn is_windows_root(s: &str) -> bool {
    s == "/" || s == "\\" || (s.len() == 3 && s.as_bytes()[1] == b':')
}

/// Drops trailing separators so `dir` and `dir/` are one entry. Never trims whitespace: spaces
/// are legal in names. Windows additionally treats `\` as a separator, keeps drive roots such as
/// `C:\` and strips a `\\?\` prefix. On macOS and Linux only a trailing `/` is removed (a
/// backslash is an ordinary name character there).
fn normalize_path(p: &str) -> String {
    let mut s = p.to_string();
    if cfg!(windows) {
        let stripped = if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            Some(format!(r"\\{rest}"))
        } else {
            s.strip_prefix(r"\\?\").map(str::to_string)
        };
        if let Some(stripped) = stripped {
            s = stripped;
        }
        while s.len() > 1 && s.ends_with(['\\', '/']) && !is_windows_root(&s) {
            s.pop();
        }
    } else {
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
    }
    s
}

fn path_key(p: &str) -> String {
    let normalized = normalize_path(p);
    // Windows paths are case-insensitive; macOS and Linux are compared exactly.
    if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

fn same_entry(a: &RecentEntry, b: &RecentEntry) -> bool {
    a.kind == b.kind
        && path_key(&a.left) == path_key(&b.left)
        && path_key(&a.right) == path_key(&b.right)
}

/// Puts `entry` first, dropping any older entry for the same pair and anything over the cap.
fn push(mut list: Vec<RecentEntry>, entry: RecentEntry) -> Vec<RecentEntry> {
    list.retain(|e| !same_entry(e, &entry));
    list.insert(0, entry);
    list.truncate(MAX_ENTRIES);
    list
}

fn remove(mut list: Vec<RecentEntry>, target: &RecentEntry) -> Vec<RecentEntry> {
    list.retain(|e| !same_entry(e, target));
    list
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn recent_path() -> PathBuf {
    data_dir().join("recent.json")
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".bak");
    path.with_file_name(name)
}

/// Copies an unusable file to `.bak` unless the backup already holds the same bytes.
fn back_up(path: &Path, bytes: &[u8]) {
    let backup = backup_path(path);
    if std::fs::read(&backup).is_ok_and(|existing| existing == bytes) {
        return;
    }
    let _ = std::fs::write(backup, bytes);
}

fn parse_items(bytes: &[u8]) -> Option<Vec<Value>> {
    let text = std::str::from_utf8(bytes).ok()?;
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    value.get("entries")?.as_array().cloned()
}

/// Reads the list, newest first. Missing file: empty. Unusable content: backed up, empty.
/// Other I/O errors are returned so the caller does not overwrite a file it could not read.
fn read_list(path: &Path) -> Result<Vec<RecentEntry>, Error> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => {
            return Err(Error::Io {
                path: path.to_path_buf(),
                source,
            })
        }
    };
    let Some(items) = parse_items(&bytes) else {
        back_up(path, &bytes);
        return Ok(Vec::new());
    };
    let mut valid: Vec<RecentEntry> = items
        .iter()
        .filter_map(|item| RecentEntry::deserialize(item).ok())
        .filter(|e| !e.left.trim().is_empty() && !e.right.trim().is_empty())
        .collect();
    if valid.is_empty() && !items.is_empty() {
        // Valid JSON but nothing usable (unknown kinds, wrong shape): keep it for recovery.
        back_up(path, &bytes);
    }
    // Repair the order even if the file was edited by hand, then keep the newest duplicate.
    valid.sort_by_key(|e| std::cmp::Reverse(e.opened_ms));
    let mut out: Vec<RecentEntry> = Vec::new();
    for entry in valid {
        if !out.iter().any(|e| same_entry(e, &entry)) {
            out.push(entry);
        }
    }
    out.truncate(MAX_ENTRIES);
    Ok(out)
}

fn save_to(path: &Path, list: &[RecentEntry]) -> Result<(), Error> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|source| Error::Io {
            path: dir.to_path_buf(),
            source,
        })?;
    }
    let json = serde_json::to_vec_pretty(&serde_json::json!({ "version": 1, "entries": list }))
        .expect("recent list serialize");
    naran_core::io::write_atomic(path, &json)
}

fn modify(path: &Path, f: impl FnOnce(Vec<RecentEntry>) -> Vec<RecentEntry>) -> Result<(), Error> {
    // Folder comparisons run in separate processes, so serialize through a lock file. History is
    // best effort: if the lock cannot be taken within the bounded wait, still write (the atomic
    // replace keeps the file valid) rather than fail or block opening a comparison.
    let _lock = match lock_beside(path, "recent.lock") {
        Ok(lock) => Some(lock),
        Err(e) => {
            eprintln!("recent.json: writing without the lock: {e}");
            None
        }
    };
    let list = f(read_list(path)?);
    save_to(path, &list)
}

/// The stored list, newest first. Existence of the paths is checked separately (`existing`).
/// A transient read error is returned so the UI keeps showing the previous list.
pub fn list() -> Result<Vec<RecentEntry>, Error> {
    read_list(&recent_path())
}

/// Paths whose existence check is still running (a hung network path keeps its thread).
static IN_FLIGHT: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

fn in_flight<R>(f: impl FnOnce(&mut HashSet<String>) -> R) -> R {
    let mut set = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut set)
}

/// For each path, whether it exists. Checks run in parallel, once per distinct path. Paths that
/// do not answer within `EXISTS_TIMEOUT` (disconnected network drive), or whose earlier check is
/// still hanging, are reported as existing so they stay usable and no more threads pile up.
pub fn existing(paths: Vec<String>) -> Vec<bool> {
    let (tx, rx) = mpsc::channel::<(String, bool)>();
    let mut pending = 0usize;
    let mut started: HashSet<&str> = HashSet::new();
    for p in &paths {
        if !started.insert(p.as_str()) {
            continue;
        }
        if !in_flight(|set| set.insert(p.clone())) {
            continue;
        }
        let tx = tx.clone();
        let owned = p.clone();
        let spawned = std::thread::Builder::new()
            .name("recent-exists".into())
            .spawn(move || {
                let exists = Path::new(&owned).exists();
                in_flight(|set| set.remove(&owned));
                let _ = tx.send((owned, exists));
            });
        match spawned {
            Ok(_) => pending += 1,
            Err(_) => {
                in_flight(|set| set.remove(p));
            }
        }
    }
    drop(tx);
    let mut answers: HashMap<String, bool> = HashMap::new();
    let deadline = Instant::now() + EXISTS_TIMEOUT;
    for _ in 0..pending {
        let left = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok((path, exists)) => {
                answers.insert(path, exists);
            }
            Err(_) => break,
        }
    }
    paths
        .iter()
        .map(|p| answers.get(p).copied().unwrap_or(true))
        .collect()
}

pub fn record(kind: RecentKind, left: String, right: String) -> Result<(), Error> {
    record_at(&recent_path(), kind, left, right, now_ms())
}

fn record_at(
    path: &Path,
    kind: RecentKind,
    left: String,
    right: String,
    opened_ms: u64,
) -> Result<(), Error> {
    if left.trim().is_empty() || right.trim().is_empty() {
        return Ok(());
    }
    let (left, right) = (normalize_path(&left), normalize_path(&right));
    let entry = RecentEntry {
        kind,
        left,
        right,
        opened_ms,
    };
    modify(path, |list| push(list, entry))
}

pub fn remove_entry(kind: RecentKind, left: String, right: String) -> Result<(), Error> {
    let target = RecentEntry {
        kind,
        left,
        right,
        opened_ms: 0,
    };
    modify(&recent_path(), |list| remove(list, &target))
}

pub fn clear() -> Result<(), Error> {
    modify(&recent_path(), |_| Vec::new())
}

/// Merges entries from a legacy virtualized `recent.json` into `real_path`, keeping newest-first
/// deduplicated entries up to `MAX_ENTRIES`. Returns `true` when `legacy_path` existed on disk.
#[cfg(any(windows, test))]
pub(crate) fn merge_from(legacy_path: &Path, real_path: &Path) -> Result<bool, Error> {
    if !legacy_path.is_file() {
        return Ok(false);
    }
    let legacy_entries = read_list(legacy_path)?;
    if !legacy_entries.is_empty() {
        modify(real_path, |mut existing| {
            existing.extend(legacy_entries);
            existing.sort_by_key(|e| std::cmp::Reverse(e.opened_ms));
            let mut out: Vec<RecentEntry> = Vec::new();
            for entry in existing {
                if !out.iter().any(|e| same_entry(e, &entry)) {
                    out.push(entry);
                }
            }
            out.truncate(MAX_ENTRIES);
            out
        })?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(left: &str, right: &str, ms: u64) -> RecentEntry {
        RecentEntry {
            kind: RecentKind::File,
            left: left.into(),
            right: right.into(),
            opened_ms: ms,
        }
    }

    #[test]
    fn newest_first_and_duplicates_move_to_the_front() {
        let list = push(Vec::new(), entry("a", "b", 1));
        let list = push(list, entry("c", "d", 2));
        let list = push(list, entry("a", "b", 3));
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].left.as_str(), list[0].opened_ms), ("a", 3));
        assert_eq!(list[1].left, "c");
    }

    #[test]
    fn kind_and_side_order_distinguish_entries() {
        let mut folder = entry("a", "b", 2);
        folder.kind = RecentKind::Folder;
        let list = push(vec![entry("a", "b", 1)], folder);
        let list = push(list, entry("b", "a", 3));
        assert_eq!(list.len(), 3);
    }

    #[test]
    fn list_is_capped() {
        let mut list = Vec::new();
        for i in 0..(MAX_ENTRIES as u64 + 5) {
            list = push(list, entry(&format!("l{i}"), "r", i));
        }
        assert_eq!(list.len(), MAX_ENTRIES);
        assert_eq!(list[0].left, format!("l{}", MAX_ENTRIES + 4));
        assert!(list.iter().all(|e| e.left != "l0"));
    }

    #[test]
    fn remove_drops_only_the_target() {
        let list = push(push(Vec::new(), entry("a", "b", 1)), entry("c", "d", 2));
        let list = remove(list, &entry("a", "b", 0));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].left, "c");
    }

    #[test]
    fn normalize_strips_trailing_separators_but_keeps_roots() {
        assert_eq!(normalize_path("/home/u/dir//"), "/home/u/dir");
        assert_eq!(normalize_path("/"), "/");
        if cfg!(windows) {
            assert_eq!(normalize_path(r"C:\a b\"), r"C:\a b");
            assert_eq!(normalize_path(r"C:\"), r"C:\");
            assert_eq!(normalize_path(r"\\?\C:\a\b\"), r"C:\a\b");
            assert_eq!(normalize_path(r"\\?\UNC\srv\share\x"), r"\\srv\share\x");
        } else {
            // Backslashes and edge whitespace are ordinary name characters on Unix.
            assert_eq!(normalize_path(r"/x/a\"), r"/x/a\");
            assert_eq!(normalize_path("/Users/me/notes "), "/Users/me/notes ");
            assert_eq!(normalize_path(" /x/y/"), " /x/y");
        }
        // Whitespace is never trimmed from stored paths.
        assert_eq!(normalize_path("  /x/y  "), "  /x/y  ");
    }

    #[test]
    fn trailing_separator_variants_are_one_entry() {
        let list = push(Vec::new(), entry("/a/b", "/c", 1));
        let list = push(list, entry("/a/b/", "/c/", 2));
        assert_eq!(list.len(), 1);
    }

    #[test]
    fn windows_paths_compare_case_insensitively_including_non_ascii() {
        let same = path_key(r"C:\Ärger\File") == path_key(r"c:\ärger\file");
        assert_eq!(same, cfg!(windows));
    }

    #[test]
    fn record_stores_normalized_paths_and_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("recent.json");
        assert!(read_list(&path).unwrap().is_empty());
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 10).unwrap();
        record_at(&path, RecentKind::Folder, "/c/".into(), "/d/".into(), 20).unwrap();
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 30).unwrap();
        let list = read_list(&path).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].left.as_str(), list[0].opened_ms), ("a", 30));
        assert_eq!(list[1].kind, RecentKind::Folder);
        assert_eq!(list[1].left, "/c");
        modify(&path, |_| Vec::new()).unwrap();
        assert!(read_list(&path).unwrap().is_empty());
    }

    #[test]
    fn concurrent_records_keep_every_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        std::thread::scope(|scope| {
            for t in 0..4u64 {
                let path = &path;
                scope.spawn(move || {
                    for i in 0..3u64 {
                        let name = format!("l{t}-{i}");
                        record_at(path, RecentKind::File, name, "r".into(), t * 10 + i + 1)
                            .unwrap();
                    }
                });
            }
        });
        assert_eq!(read_list(&path).unwrap().len(), 12);
    }

    #[test]
    fn blank_paths_are_not_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        record_at(&path, RecentKind::File, " ".into(), "b".into(), 1).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn corrupt_file_is_backed_up_and_treated_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(read_list(&path).unwrap().is_empty());
        let bak = dir.path().join("recent.json.bak");
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ not json");
        // Reading again does not rewrite an identical backup.
        assert!(read_list(&path).unwrap().is_empty());
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ not json");
        // The next record starts a fresh, valid file.
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 5).unwrap();
        assert_eq!(read_list(&path).unwrap().len(), 1);
    }

    #[test]
    fn non_utf8_file_is_backed_up_not_silently_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        let bytes = [0xff, 0xfe, 0x80, b'{'];
        std::fs::write(&path, bytes).unwrap();
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 5).unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("recent.json.bak")).unwrap(),
            bytes
        );
        assert_eq!(read_list(&path).unwrap().len(), 1);
    }

    #[test]
    fn all_invalid_entries_count_as_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        let text =
            r#"{"version":1,"entries":[{"kind":"bogus","left":"x","right":"y","openedMs":1}]}"#;
        std::fs::write(&path, text).unwrap();
        assert!(read_list(&path).unwrap().is_empty());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("recent.json.bak")).unwrap(),
            text
        );
    }

    #[test]
    fn unreadable_file_is_reported_and_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        // A directory in place of the file fails to read with a non-NotFound error.
        let path = dir.path().join("recent.json");
        std::fs::create_dir(&path).unwrap();
        assert!(record_at(&path, RecentKind::File, "a".into(), "b".into(), 1).is_err());
        assert!(path.is_dir());
        assert!(!dir.path().join("recent.json.bak").exists());
    }

    #[test]
    fn invalid_entries_are_skipped_and_order_is_repaired() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recent.json");
        let text = serde_json::json!({
            "version": 1,
            "entries": [
                {"kind": "file", "left": "old", "right": "r", "openedMs": 1},
                {"kind": "bogus", "left": "x", "right": "y", "openedMs": 9},
                {"kind": "file", "left": "", "right": "y", "openedMs": 9},
                {"kind": "folder", "left": "new", "right": "r", "openedMs": 2},
                {"kind": "file", "left": "old", "right": "r", "openedMs": 3}
            ]
        });
        std::fs::write(&path, text.to_string()).unwrap();
        let list = read_list(&path).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].left.as_str(), list[0].opened_ms), ("old", 3));
        assert_eq!(list[1].left, "new");
        assert!(!dir.path().join("recent.json.bak").exists());
    }

    #[test]
    fn existing_reports_per_path() {
        let dir = tempfile::tempdir().unwrap();
        let here = dir.path().to_string_lossy().into_owned();
        let gone = dir.path().join("nope").to_string_lossy().into_owned();
        // Duplicates are answered consistently from a single check.
        assert_eq!(
            existing(vec![here.clone(), gone, here]),
            [true, false, true]
        );
    }

    #[test]
    fn merge_from_combines_and_deduplicates_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("legacy").join("recent.json");
        let real = dir.path().join("real").join("recent.json");

        assert!(!merge_from(&legacy, &real).unwrap());
        assert!(!real.exists());

        record_at(&real, RecentKind::File, "a".into(), "b".into(), 10).unwrap();
        record_at(&real, RecentKind::File, "c".into(), "d".into(), 20).unwrap();
        record_at(&legacy, RecentKind::File, "a".into(), "b".into(), 30).unwrap();
        record_at(&legacy, RecentKind::Folder, "e".into(), "f".into(), 25).unwrap();
        for i in 0..MAX_ENTRIES as u64 {
            record_at(
                &legacy,
                RecentKind::File,
                format!("old-{i}"),
                "r".into(),
                i + 1,
            )
            .unwrap();
        }

        assert!(merge_from(&legacy, &real).unwrap());
        let merged = read_list(&real).unwrap();
        assert_eq!(merged.len(), MAX_ENTRIES);
        assert_eq!((merged[0].left.as_str(), merged[0].opened_ms), ("a", 30));
        assert_eq!(merged[1].left, "e");
        assert_eq!(merged[2].left, "c");
        assert_eq!(
            merged
                .iter()
                .filter(|e| e.left == "a" && e.right == "b")
                .count(),
            1
        );
    }
}
