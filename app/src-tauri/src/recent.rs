//! Recent comparisons stored in `recent.json` next to `settings.json` (local only).
//!
//! Entries are unique per (kind, left, right), newest first, capped at `MAX_ENTRIES`. Loading is
//! lenient: invalid entries are dropped, and a file that is not valid JSON is copied to
//! `recent.json.bak` before the next save overwrites it.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use naran_core::Error;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::settings::{data_dir, lock_beside};

pub const MAX_ENTRIES: usize = 20;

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

/// An entry as shown to the UI, with whether either path no longer exists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    #[serde(flatten)]
    pub entry: RecentEntry,
    pub missing: bool,
}

fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

fn same_entry(a: &RecentEntry, b: &RecentEntry) -> bool {
    a.kind == b.kind && same_path(&a.left, &b.left) && same_path(&a.right, &b.right)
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

/// Reads the list, newest first. Missing file: empty. Corrupt file: backed up, empty.
fn load_from(path: &Path) -> Vec<RecentEntry> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let parsed = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'));
    let items = match &parsed {
        Ok(v) => v.get("entries").and_then(Value::as_array),
        Err(_) => None,
    };
    let Some(items) = items else {
        let _ = std::fs::copy(path, backup_path(path));
        return Vec::new();
    };
    let mut valid: Vec<RecentEntry> = items
        .iter()
        .filter_map(|item| RecentEntry::deserialize(item).ok())
        .filter(|e| !e.left.is_empty() && !e.right.is_empty())
        .collect();
    // Repair the order even if the file was edited by hand, then keep the newest duplicate.
    valid.sort_by_key(|e| std::cmp::Reverse(e.opened_ms));
    let mut out: Vec<RecentEntry> = Vec::new();
    for entry in valid {
        if !out.iter().any(|e| same_entry(e, &entry)) {
            out.push(entry);
        }
    }
    out.truncate(MAX_ENTRIES);
    out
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
    let _lock = lock_beside(path, "recent.lock").ok();
    let list = f(load_from(path));
    save_to(path, &list)
}

/// Loads the list and marks entries whose left or right path no longer exists.
pub fn list() -> Vec<RecentItem> {
    load_from(&recent_path())
        .into_iter()
        .map(|entry| {
            let missing = !Path::new(&entry.left).exists() || !Path::new(&entry.right).exists();
            RecentItem { entry, missing }
        })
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
    fn record_round_trips_and_clear_empties() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("recent.json");
        assert!(load_from(&path).is_empty());
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 10).unwrap();
        record_at(&path, RecentKind::Folder, "c".into(), "d".into(), 20).unwrap();
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 30).unwrap();
        let list = load_from(&path);
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].left.as_str(), list[0].opened_ms), ("a", 30));
        assert_eq!(list[1].kind, RecentKind::Folder);
        modify(&path, |_| Vec::new()).unwrap();
        assert!(load_from(&path).is_empty());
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
        assert_eq!(load_from(&path).len(), 12);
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
        assert!(load_from(&path).is_empty());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("recent.json.bak")).unwrap(),
            "{ not json"
        );
        // The next record starts a fresh, valid file.
        record_at(&path, RecentKind::File, "a".into(), "b".into(), 5).unwrap();
        assert_eq!(load_from(&path).len(), 1);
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
        let list = load_from(&path);
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].left.as_str(), list[0].opened_ms), ("old", 3));
        assert_eq!(list[1].left, "new");
        assert!(!dir.path().join("recent.json.bak").exists());
    }
}
