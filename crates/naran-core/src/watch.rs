//! Change detection for open files.
//!
//! The app compares a cheap metadata stamp (size, modification time, inode) of the few files
//! that are open in compare tabs. What triggers a comparison is up to the caller: OS file
//! notifications on the parent directories (which also catch the "write a temp file, then
//! rename over the original" pattern of most editors), plus polling as a fallback where
//! notifications are unavailable or unreliable. The stamp is the source of truth either way, so
//! spurious or missing event details do not matter.
//!
//! [`Tracker`] holds the pure logic: it reports a path only after its stamp changed AND stayed
//! the same for one more observation, so a file that is still being written is not reported
//! half-way (debounce).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

/// Wait between the first sight of a change and its confirmation.
pub const SETTLE_INTERVAL: Duration = Duration::from_millis(200);
/// Poll interval while notifications are unavailable.
pub const FALLBACK_POLL_INTERVAL: Duration = Duration::from_millis(500);
/// Re-check interval while notifications work (catches events a file system never delivers).
pub const SAFETY_POLL_INTERVAL: Duration = Duration::from_secs(5);

/// How long to wait before the next stamp check.
pub fn poll_interval(pending: bool, fast: bool) -> Duration {
    if pending {
        SETTLE_INTERVAL
    } else if fast {
        FALLBACK_POLL_INTERVAL
    } else {
        SAFETY_POLL_INTERVAL
    }
}

/// Closest two polls triggered by events may follow each other. A continuously written file
/// or an error storm must not turn into hundreds of stat rounds per second.
pub const MIN_POLL_SPACING: Duration = Duration::from_millis(50);

/// Deadline bookkeeping of the watcher loop. The deadline only moves when a poll happens or a
/// relevant event asks for one, never because some unrelated message arrived: a busy folder
/// (logs, temp files) must not postpone the confirmation of a pending change or the safety check.
#[derive(Debug, Clone, Copy)]
pub struct Schedule {
    next_poll: Instant,
    last_poll: Option<Instant>,
}

impl Schedule {
    pub fn new(now: Instant) -> Self {
        Self {
            next_poll: now,
            last_poll: None,
        }
    }

    /// How long the loop may block waiting for messages.
    pub fn wait(&self, now: Instant) -> Duration {
        self.next_poll.saturating_duration_since(now)
    }

    pub fn due(&self, now: Instant) -> bool {
        now >= self.next_poll
    }

    /// A relevant event (or a registration change) wants a check right away, but never sooner
    /// than [`MIN_POLL_SPACING`] after the previous poll.
    pub fn poll_soon(&mut self, now: Instant) {
        let earliest = match self.last_poll {
            Some(last) => (last + MIN_POLL_SPACING).max(now),
            None => now,
        };
        self.next_poll = self.next_poll.min(earliest);
    }

    /// A poll just ran: the next one is due after `interval`.
    pub fn polled(&mut self, now: Instant, interval: Duration) {
        self.last_poll = Some(now);
        self.next_poll = now + interval;
    }
}

/// Cheap description of a file's on-disk state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileStamp {
    /// The path does not exist (or is not readable as a file).
    Missing,
    Present {
        len: u64,
        /// Modification time in nanoseconds since the Unix epoch, when available.
        modified_ns: Option<u128>,
        /// Inode on Unix; replaced files get a new one even if size and time match.
        id: Option<u64>,
        /// Inode change time (Unix) or NTFS ChangeTime (Windows) in nanoseconds. Unlike the
        /// modification time it cannot be set back by tools, so same-size same-mtime
        /// replacements (robocopy, unzip) still differ. `None` where the file system does not
        /// keep one (FAT/exFAT), see [`FileStamp::has_change_time`].
        changed_ns: Option<i128>,
        /// Device (Unix) or volume serial number (Windows).
        volume: Option<u64>,
    },
}

type StampParts = (u64, Option<u128>, Option<u64>, Option<i128>, Option<u64>);

impl FileStamp {
    fn parts(&self) -> Option<StampParts> {
        match self {
            FileStamp::Missing => None,
            FileStamp::Present {
                len,
                modified_ns,
                id,
                changed_ns,
                volume,
            } => Some((*len, *modified_ns, *id, *changed_ns, *volume)),
        }
    }

    /// Equality for change detection: identity fields (file id, change time, volume) only count
    /// when both stamps know them. They are unknown when the file could not be opened for the
    /// extra query (e.g. an exclusive lock), which must not look like a change.
    pub fn same_as(&self, other: &FileStamp) -> bool {
        fn agree<T: PartialEq>(a: &Option<T>, b: &Option<T>) -> bool {
            match (a, b) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            }
        }
        match (self.parts(), other.parts()) {
            (None, None) => true,
            (Some(a), Some(b)) => {
                a.0 == b.0
                    && a.1 == b.1
                    && agree(&a.2, &b.2)
                    && agree(&a.3, &b.3)
                    && agree(&a.4, &b.4)
            }
            _ => false,
        }
    }

    /// This stamp with the identity fields it lacks taken from `other` (a stamp of the same
    /// file). Keeps the more complete picture, so a baseline taken while the extra query failed
    /// does not stay blind to identity-only replacements forever.
    pub fn filled_from(&self, other: &FileStamp) -> FileStamp {
        let (Some(a), Some(b)) = (self.parts(), other.parts()) else {
            return self.clone();
        };
        FileStamp::Present {
            len: a.0,
            modified_ns: a.1,
            id: a.2.or(b.2),
            changed_ns: a.3.or(b.3),
            volume: a.4.or(b.4),
        }
    }

    /// Whether the stamp includes a change time, which is what makes "same stamp, same content"
    /// trustworthy. Without it a rewrite with equal size and modification time is invisible.
    pub fn has_change_time(&self) -> bool {
        match self {
            FileStamp::Present { changed_ns, .. } => changed_ns.is_some(),
            FileStamp::Missing => false,
        }
    }
}

/// Whether notifications should not be used for files in `dir` and polling is used instead: on
/// Windows removable and network drives (a watch handle can block ejecting, and shares rarely
/// deliver events). Elsewhere false; the periodic safety check covers silent file systems.
#[cfg(windows)]
pub fn needs_polling(dir: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};

    // GetDriveTypeW results (winbase.h).
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_CDROM: u32 = 5;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;

    let Some(Component::Prefix(prefix)) = dir.components().next() else {
        return false;
    };
    let letter = match prefix.kind() {
        Prefix::UNC(..) | Prefix::VerbatimUNC(..) => return true,
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
        _ => return false,
    };
    // First the drive letter's root: a purely local lookup, safe even for a mapped network
    // drive whose server does not answer.
    let letter_root = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    // SAFETY: letter_root is a NUL terminated wide string that outlives the call.
    let kind = unsafe { GetDriveTypeW(letter_root.as_ptr()) };
    if matches!(kind, DRIVE_REMOVABLE | DRIVE_REMOTE | DRIVE_CDROM) {
        return true;
    }
    if kind != DRIVE_FIXED {
        return false;
    }
    // A fixed drive may hold folders that mount another volume. GetVolumePathNameW can walk
    // the path (remote I/O on a network volume), which is why it only runs for local drives.
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut root = vec![0u16; 1024];
    let len = root.len() as u32;
    // SAFETY: wide is NUL terminated and root is writable for `len` elements.
    let found = unsafe { GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), len) };
    if found == 0 {
        return false;
    }
    // SAFETY: GetVolumePathNameW wrote a NUL terminated string into root.
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    matches!(kind, DRIVE_REMOVABLE | DRIVE_REMOTE | DRIVE_CDROM)
}

#[cfg(not(windows))]
pub fn needs_polling(_dir: &Path) -> bool {
    false
}

/// NTFS file index, volume serial and ChangeTime of a file (each `None` if unavailable).
#[cfg(windows)]
fn windows_extras(path: &Path) -> (Option<u64>, Option<u64>, Option<i128>) {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO,
    };

    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const SHARE_ALL: u32 = 0x7; // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE

    // Attributes only, shared with everybody: this opens even a file another program holds
    // exclusively for writing, never conflicts with its sharing mode, does not touch the data
    // (no oplocks broken, nothing for a virus scanner to read) and tells `None` from a change
    // via `FileStamp::same_as` when it fails anyway.
    let opened = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(SHARE_ALL)
        .open(path);
    let Ok(file) = opened else {
        return (None, None, None);
    };
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info is writable for the duration of the call.
    let (id, volume) = if unsafe { GetFileInformationByHandle(handle, &mut info) } != 0 {
        let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        (Some(index), Some(u64::from(info.dwVolumeSerialNumber)))
    } else {
        (None, None)
    };
    // SAFETY: FILE_BASIC_INFO is plain data, all zeroes is valid.
    let mut basic: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<FILE_BASIC_INFO>() as u32;
    // SAFETY: the handle is live and basic is writable for `size` bytes.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileBasicInfo,
            std::ptr::from_mut(&mut basic).cast(),
            size,
        )
    };
    // File systems without a change time report 0.
    let changed = (ok != 0 && basic.ChangeTime != 0).then(|| i128::from(basic.ChangeTime));
    (id, volume, changed)
}

/// Directory to watch for events about `path` (its parent, so renames over the file are seen).
pub fn watch_dir(path: &Path) -> PathBuf {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.to_path_buf(),
        _ => PathBuf::from("."),
    }
}

/// Whether an event naming `event_paths` may concern one of the `watched` files. Compares file
/// names only (case-insensitively), because backends report paths in differing forms (symlinks
/// resolved, `\\?\` prefixes, other case). An event without paths is always relevant.
pub fn touches_any(event_paths: &[PathBuf], watched: &[PathBuf]) -> bool {
    let name = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_lowercase());
    event_paths.is_empty()
        || event_paths.iter().any(|e| {
            let e = name(e);
            e.is_some() && watched.iter().any(|w| name(w) == e)
        })
}

/// Reads the current stamp of `path`.
pub fn stamp(path: &Path) -> FileStamp {
    let Ok(meta) = std::fs::metadata(path) else {
        return FileStamp::Missing;
    };
    if !meta.is_file() {
        return FileStamp::Missing;
    }
    let modified_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos());
    #[cfg(unix)]
    let (id, changed_ns, volume) = {
        use std::os::unix::fs::MetadataExt;
        let changed = i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec());
        (Some(meta.ino()), Some(changed), Some(meta.dev()))
    };
    #[cfg(windows)]
    let (id, changed_ns, volume) = {
        let (id, volume, changed) = windows_extras(path);
        (id, changed, volume)
    };
    #[cfg(not(any(unix, windows)))]
    let (id, changed_ns, volume) = (None, None, None);
    FileStamp::Present {
        len: meta.len(),
        modified_ns,
        id,
        changed_ns,
        volume,
    }
}

#[derive(Debug)]
struct Entry {
    /// The last state that was reported (or the initial baseline).
    stable: FileStamp,
    /// A different state seen once but not yet confirmed by a second observation.
    pending: Option<FileStamp>,
}

/// Debouncing change tracker for a set of paths.
#[derive(Debug, Default)]
pub struct Tracker {
    entries: HashMap<PathBuf, Entry>,
}

impl Tracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Stops tracking every path that is not in `keep`.
    pub fn retain(&mut self, keep: &HashSet<PathBuf>) {
        self.entries.retain(|path, _| keep.contains(path));
    }

    /// Whether some path changed but has not been confirmed yet (another observation is due).
    pub fn has_pending(&self) -> bool {
        self.entries.values().any(|e| e.pending.is_some())
    }

    /// Whether `path` already has a baseline.
    pub fn is_tracked(&self, path: &Path) -> bool {
        self.entries.contains_key(path)
    }

    /// Records a new observation. Returns true when the path changed and the change has settled.
    /// The first observation of a path only sets the baseline.
    pub fn observe(&mut self, path: &Path, now: FileStamp) -> bool {
        let Some(entry) = self.entries.get_mut(path) else {
            self.entries.insert(
                path.to_path_buf(),
                Entry {
                    stable: now,
                    pending: None,
                },
            );
            return false;
        };
        if now.same_as(&entry.stable) {
            // Back to the reported state: a transient change is forgotten. Learn identity
            // details that were unknown so far.
            entry.stable = entry.stable.filled_from(&now);
            entry.pending = None;
            return false;
        }
        let confirmed = entry
            .pending
            .as_ref()
            .filter(|p| p.same_as(&now))
            .map(|p| p.filled_from(&now));
        if let Some(settled) = confirmed {
            entry.stable = settled;
            entry.pending = None;
            return true;
        }
        entry.pending = Some(now);
        false
    }
}

/// The set of watched files of all open tabs plus the change [`Tracker`]. Pure bookkeeping: it
/// never touches the file system, so callers read stamps outside any lock and feed them in.
#[derive(Debug, Default)]
pub struct Registry {
    tabs: HashMap<String, Vec<String>>,
    /// Highest call number applied per tab; older (out of order) calls are dropped.
    seqs: HashMap<String, u64>,
    tracker: Tracker,
}

impl Registry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Sets the files watched for `tab` (an empty list unregisters it). `seq` must grow with
    /// every call for the same tab: a call that arrives late (older than one already applied)
    /// is ignored and false is returned. Paths shared by several tabs stay watched until the
    /// last tab drops them.
    pub fn set_paths(&mut self, tab: &str, seq: u64, paths: Vec<String>) -> bool {
        if self.seqs.get(tab).is_some_and(|&last| seq <= last) {
            return false;
        }
        self.seqs.insert(tab.to_string(), seq);
        if paths.is_empty() {
            self.tabs.remove(tab);
        } else {
            self.tabs.insert(tab.to_string(), paths);
        }
        let keep: HashSet<PathBuf> = self.watched().iter().map(PathBuf::from).collect();
        self.tracker.retain(&keep);
        true
    }

    /// Forgets everything (the UI restarted and numbers its calls from scratch).
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// Every watched path, once, exactly as the UI wrote it.
    pub fn watched(&self) -> HashSet<String> {
        self.tabs.values().flatten().cloned().collect()
    }

    /// The directories whose events concern the watched files.
    pub fn watched_dirs(&self) -> HashSet<PathBuf> {
        self.watched()
            .iter()
            .map(|p| watch_dir(Path::new(p)))
            .collect()
    }

    /// Watched paths that still need a baseline stamp.
    pub fn untracked(&self) -> Vec<String> {
        let mut paths: Vec<String> = self
            .watched()
            .into_iter()
            .filter(|p| !self.tracker.is_tracked(Path::new(p)))
            .collect();
        paths.sort();
        paths
    }

    /// Records the initial state of a path (ignored if it is no longer watched or known).
    pub fn baseline(&mut self, path: &str, now: FileStamp) {
        let known = self.tracker.is_tracked(Path::new(path));
        if !known && self.watched().contains(path) {
            self.tracker.observe(Path::new(path), now);
        }
    }

    /// Feeds freshly read stamps in; returns the paths that changed and settled. A path that
    /// was unwatched while its stamp was being read is skipped.
    pub fn apply(&mut self, stamps: Vec<(String, FileStamp)>) -> Vec<String> {
        let watched = self.watched();
        let mut changed = Vec::new();
        for (path, now) in stamps {
            if watched.contains(&path) && self.tracker.observe(Path::new(&path), now) {
                changed.push(path);
            }
        }
        changed.sort();
        changed
    }

    pub fn has_pending(&self) -> bool {
        self.tracker.has_pending()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn present(len: u64, ns: u128) -> FileStamp {
        FileStamp::Present {
            len,
            modified_ns: Some(ns),
            id: None,
            changed_ns: None,
            volume: None,
        }
    }

    #[test]
    fn first_observation_is_only_a_baseline() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        assert!(!t.is_tracked(p));
        assert!(!t.observe(p, present(1, 1)));
        assert!(t.is_tracked(p));
        assert!(!t.observe(p, present(1, 1)));
    }

    #[test]
    fn change_is_reported_once_after_it_settles() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.observe(p, present(2, 2)), "first sight is debounced");
        assert!(t.observe(p, present(2, 2)), "confirmed by the next poll");
        assert!(!t.observe(p, present(2, 2)), "not reported again");
    }

    #[test]
    fn file_still_being_written_is_not_reported() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.observe(p, present(2, 2)));
        assert!(!t.observe(p, present(3, 3)));
        assert!(!t.observe(p, present(4, 4)));
        assert!(t.observe(p, present(4, 4)));
    }

    #[test]
    fn transient_change_that_reverts_is_ignored() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.observe(p, present(2, 2)));
        assert!(!t.observe(p, present(1, 1)));
        assert!(!t.observe(p, present(2, 2)), "debounce starts over");
    }

    #[test]
    fn deletion_and_recreation_are_reported() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.observe(p, FileStamp::Missing));
        assert!(t.observe(p, FileStamp::Missing));
        assert!(!t.observe(p, present(1, 1)));
        assert!(t.observe(p, present(1, 1)));
    }

    #[test]
    fn retain_forgets_unlisted_paths() {
        let mut t = Tracker::new();
        let (a, b) = (Path::new("a"), Path::new("b"));
        t.observe(a, present(1, 1));
        t.observe(b, present(1, 1));
        t.retain(&HashSet::from([a.to_path_buf()]));
        assert!(t.is_tracked(a));
        assert!(!t.is_tracked(b));
    }

    #[test]
    fn pending_is_visible_until_confirmed() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.has_pending());
        t.observe(p, present(2, 2));
        assert!(t.has_pending());
        t.observe(p, present(2, 2));
        assert!(!t.has_pending());
    }

    #[test]
    fn watch_dir_is_the_parent() {
        assert_eq!(watch_dir(Path::new("/a/b/c.txt")), PathBuf::from("/a/b"));
        assert_eq!(watch_dir(Path::new("c.txt")), PathBuf::from("."));
    }

    #[test]
    fn touches_any_matches_by_file_name() {
        let watched = vec![PathBuf::from("/x/Notes.TXT"), PathBuf::from("/y/b.rs")];
        assert!(touches_any(
            &[PathBuf::from("/private/x/notes.txt")],
            &watched
        ));
        assert!(touches_any(&[PathBuf::from("/q/b.rs")], &watched));
        assert!(touches_any(
            &[PathBuf::from("/q/z"), PathBuf::from("/x/b.rs")],
            &watched
        ));
        assert!(!touches_any(&[PathBuf::from("/x/other.txt")], &watched));
        assert!(touches_any(&[], &watched), "no paths: cannot rule it out");
    }

    fn registry_with(paths: &[&str]) -> Registry {
        let mut r = Registry::new();
        assert!(r.set_paths("t1", 1, paths.iter().map(|p| p.to_string()).collect()));
        for p in r.untracked() {
            r.baseline(&p, present(1, 1));
        }
        r
    }

    #[test]
    fn registry_reports_changes_of_watched_paths_only() {
        let mut r = registry_with(&["/a/x.txt"]);
        assert!(r.untracked().is_empty());
        assert!(r.apply(vec![("/a/x.txt".into(), present(2, 2))]).is_empty());
        assert!(r.has_pending());
        assert_eq!(
            r.apply(vec![("/a/x.txt".into(), present(2, 2))]),
            vec!["/a/x.txt".to_string()]
        );
        assert!(!r.has_pending());
    }

    #[test]
    fn registry_keeps_shared_paths_until_the_last_tab_leaves() {
        let mut r = registry_with(&["/a/x.txt"]);
        assert!(r.set_paths("t2", 1, vec!["/a/x.txt".into(), "/b/y.txt".into()]));
        assert_eq!(r.untracked(), vec!["/b/y.txt".to_string()]);
        assert!(r.set_paths("t1", 2, vec![]));
        assert!(r.watched().contains("/a/x.txt"), "t2 still watches it");
        assert!(r.set_paths("t2", 2, vec![]));
        assert!(r.watched().is_empty());
        assert!(r.watched_dirs().is_empty());
    }

    #[test]
    fn registry_drops_calls_that_arrive_out_of_order() {
        let mut r = Registry::new();
        assert!(
            r.set_paths("t1", 2, vec![]),
            "unregister (newer) arrives first"
        );
        assert!(
            !r.set_paths("t1", 1, vec!["/a/x.txt".into()]),
            "late register is ignored"
        );
        assert!(r.watched().is_empty());
        assert!(
            !r.set_paths("t1", 2, vec!["/a/x.txt".into()]),
            "same number is a duplicate"
        );
    }

    #[test]
    fn registry_skips_a_path_removed_while_it_was_being_polled() {
        let mut r = registry_with(&["/a/x.txt"]);
        let stamps = vec![("/a/x.txt".to_string(), present(9, 9))];
        assert!(r.set_paths("t1", 2, vec![]));
        assert!(r.apply(stamps.clone()).is_empty());
        assert!(r.apply(stamps).is_empty());
    }

    #[test]
    fn registry_clear_allows_numbering_to_restart() {
        let mut r = registry_with(&["/a/x.txt"]);
        r.clear();
        assert!(r.watched().is_empty());
        assert!(r.set_paths("t1", 1, vec!["/a/x.txt".into()]));
    }

    #[test]
    fn registry_lists_each_directory_once() {
        let r = registry_with(&["/a/x.txt", "/a/y.txt", "/b/z.txt"]);
        let dirs = r.watched_dirs();
        assert_eq!(dirs.len(), 2);
        assert!(dirs.contains(Path::new("/a")) && dirs.contains(Path::new("/b")));
    }

    #[test]
    fn busy_neighbours_do_not_postpone_confirmation_or_the_safety_check() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        // A change was just seen: the confirmation is due after the settle interval, even though
        // unrelated events arrive every 50 ms (they never touch the schedule).
        let mut s = Schedule::new(t0);
        s.polled(t0, poll_interval(true, false));
        let mut confirmed_at = None;
        for step in 1..=10u32 {
            let now = t0 + ms(50) * step;
            if s.due(now) {
                confirmed_at = Some(now - t0);
                break;
            }
        }
        assert_eq!(confirmed_at, Some(ms(200)));
        // With nothing pending, the safety check still runs after its interval.
        s.polled(t0, poll_interval(false, false));
        let first_due = (1..=200u32)
            .map(|i| t0 + ms(50) * i)
            .find(|now| s.due(*now))
            .map(|now| now - t0);
        assert_eq!(first_due, Some(SAFETY_POLL_INTERVAL));
    }

    #[test]
    fn relevant_events_and_registrations_poll_right_away() {
        let t0 = Instant::now();
        let mut s = Schedule::new(t0);
        s.polled(t0, SAFETY_POLL_INTERVAL);
        assert!(!s.due(t0 + Duration::from_secs(1)));
        assert_eq!(s.wait(t0), SAFETY_POLL_INTERVAL);
        s.poll_soon(t0 + Duration::from_secs(1));
        assert!(s.due(t0 + Duration::from_secs(1)));
        assert_eq!(s.wait(t0 + Duration::from_secs(9)), Duration::ZERO);
    }

    #[test]
    fn an_event_storm_is_coalesced_into_a_few_polls() {
        let t0 = Instant::now();
        let mut s = Schedule::new(t0);
        let mut polls = 0;
        // A relevant event (or backend error) every millisecond for one second.
        for ms in 0..1000u64 {
            let now = t0 + Duration::from_millis(ms);
            if s.due(now) {
                polls += 1;
                s.polled(now, poll_interval(true, false));
            }
            s.poll_soon(now);
        }
        assert!(polls <= 20, "{polls} polls");
        assert!(polls >= 15, "still polls regularly: {polls}");
    }

    #[test]
    fn unknown_identity_is_not_a_change() {
        let known = FileStamp::Present {
            len: 1,
            modified_ns: Some(1),
            id: Some(7),
            changed_ns: Some(5),
            volume: Some(2),
        };
        let unknown = present(1, 1);
        assert!(known.same_as(&unknown) && unknown.same_as(&known));
        let other_file = FileStamp::Present {
            len: 1,
            modified_ns: Some(1),
            id: Some(8),
            changed_ns: Some(5),
            volume: Some(2),
        };
        assert!(!known.same_as(&other_file));
        assert!(!known.same_as(&FileStamp::Missing));
        assert!(!unknown.same_as(&present(2, 1)));
    }

    fn with_id(id: Option<u64>) -> FileStamp {
        FileStamp::Present {
            len: 1,
            modified_ns: Some(1),
            id,
            changed_ns: id.map(i128::from),
            volume: None,
        }
    }

    #[test]
    fn a_baseline_without_identity_learns_it_and_then_catches_identity_only_changes() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, with_id(None));
        // Same size and mtime, but now the identity is known: not a change, yet remembered.
        assert!(!t.observe(p, with_id(Some(7))));
        // A replacement with equal size and mtime and another identity is a change.
        assert!(!t.observe(p, with_id(Some(8))));
        assert!(t.observe(p, with_id(Some(8))));
    }

    #[test]
    fn a_confirmed_change_keeps_the_more_complete_stamp() {
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, present(1, 1));
        assert!(!t.observe(p, FileStamp::Missing));
        assert!(t.observe(p, FileStamp::Missing));
        // The file is back: first seen with identity, confirmed by a read that lacked it.
        assert!(!t.observe(p, with_id(Some(9))));
        assert!(t.observe(p, with_id(None)));
        // The baseline kept the identity from the first sight: another file is detected.
        assert!(!t.observe(p, with_id(Some(10))));
        assert!(t.observe(p, with_id(Some(10))));
    }

    #[test]
    fn tracker_ignores_identity_that_becomes_unknown() {
        let known = FileStamp::Present {
            len: 1,
            modified_ns: Some(1),
            id: Some(7),
            changed_ns: Some(5),
            volume: Some(2),
        };
        let mut t = Tracker::new();
        let p = Path::new("a.txt");
        t.observe(p, known);
        // The extra query failed twice in a row (file locked): nothing happened to the file.
        assert!(!t.observe(p, present(1, 1)));
        assert!(!t.observe(p, present(1, 1)));
        assert!(!t.has_pending());
    }

    #[test]
    fn poll_interval_prefers_confirmation_then_fallback_then_safety() {
        assert_eq!(poll_interval(true, true), SETTLE_INTERVAL);
        assert_eq!(poll_interval(false, true), FALLBACK_POLL_INTERVAL);
        assert_eq!(poll_interval(false, false), SAFETY_POLL_INTERVAL);
    }

    #[test]
    fn only_stamps_with_a_change_time_vouch_for_unchanged_content() {
        let with = FileStamp::Present {
            len: 1,
            modified_ns: Some(1),
            id: None,
            changed_ns: Some(5),
            volume: None,
        };
        assert!(with.has_change_time());
        assert!(!present(1, 1).has_change_time());
        assert!(!FileStamp::Missing.has_change_time());
    }

    #[test]
    fn stamp_reflects_the_file_system() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.txt");
        assert_eq!(stamp(&path), FileStamp::Missing);
        std::fs::write(&path, "one").unwrap();
        let first = stamp(&path);
        assert!(matches!(first, FileStamp::Present { len: 3, .. }));
        std::fs::write(&path, "three").unwrap();
        assert_ne!(stamp(&path), first);
        assert_eq!(
            stamp(dir.path()),
            FileStamp::Missing,
            "a folder is not a file"
        );
    }
}
