//! Folder comparison.
//!
//! Stages:
//! 1. Scan both folders recursively (symlinks/junctions are listed but never followed).
//! 2. Pair entries by relative path (case-insensitive on Windows).
//! 3. Quick verdict from size + modification time.
//! 4. Content verdict (streaming byte comparison, early exit) for files still `Pending`.
//! 5. Aggregate directory status from descendants.
//!
//! Results are streamed through a callback as [`FolderEvent`]s so the Tauri layer can forward
//! them as `folder-progress` / `folder-result` events. Cancellation uses [`CancelToken`].

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

/// Shared cancellation flag. Clone it and call [`CancelToken::cancel`] from another thread.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FolderOptions {
    /// `true`: every pair of equal-size files is compared byte by byte.
    /// `false` (quick mode): equal size and mtime (within tolerance) means `Same`, otherwise `Different`.
    pub compare_contents: bool,
    /// Quick mode only: modification times closer than this are treated as equal.
    /// Default 0 (exact); use 2000 for FAT volumes (2s granularity).
    pub mtime_tolerance_ms: u64,
    /// Entry names (file or folder, any depth) to skip, e.g. `[".git", "node_modules"]`.
    pub exclude_names: Vec<String>,
    /// File types included in the comparison.
    pub file_filter: FileFilter,
    /// Semicolon-separated whole-filename wildcards; overrides the legacy preset when present.
    pub file_patterns: Option<String>,
    /// Match names case-insensitively. Defaults to `true` on Windows and macOS (case-insensitive default file systems).
    pub case_insensitive: bool,
    /// Entries per streamed batch.
    pub batch_size: usize,
    /// Worker threads for content comparison.
    pub threads: usize,
}

impl Default for FolderOptions {
    fn default() -> Self {
        Self {
            compare_contents: true,
            mtime_tolerance_ms: 0,
            exclude_names: Vec::new(),
            file_filter: FileFilter::All,
            file_patterns: None,
            case_insensitive: cfg!(any(windows, target_os = "macos")),
            batch_size: 500,
            threads: 4,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileFilter {
    #[default]
    All,
    Csharp,
    Cpp,
    Mfc,
    Java,
    Python,
    Web,
    Rust,
}

impl FileFilter {
    fn patterns(self) -> &'static str {
        static PRESETS: std::sync::OnceLock<HashMap<String, String>> = std::sync::OnceLock::new();
        let presets = PRESETS.get_or_init(|| {
            serde_json::from_str(include_str!("filter-presets.json")).expect("valid filter presets")
        });
        let key = match self {
            Self::All => "all",
            Self::Csharp => "csharp",
            Self::Cpp => "cpp",
            Self::Mfc => "mfc",
            Self::Java => "java",
            Self::Python => "python",
            Self::Web => "web",
            Self::Rust => "rust",
        };
        &presets[key]
    }
}

/// Whole-name glob matcher supporting only '*' and '?'.
fn wildcard_matches(p: &[char], n: &[char], case_insensitive: bool) -> bool {
    let same_char = |a: char, b: char| {
        a == b
            || (case_insensitive
                && if a.is_ascii() && b.is_ascii() {
                    a.eq_ignore_ascii_case(&b)
                } else {
                    a.to_lowercase().eq(b.to_lowercase())
                })
    };
    let (mut pi, mut ni, mut star, mut retry) = (0, 0, None, 0);
    while ni < n.len() {
        if pi < p.len() && (p[pi] == '?' || same_char(p[pi], n[ni])) {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            pi += 1;
            retry = ni;
        } else if let Some(i) = star {
            retry += 1;
            ni = retry;
            pi = i + 1;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Dir,
    /// Symlink or junction (reparse point); never followed.
    Link,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryStatus {
    Same,
    Different,
    LeftOnly,
    RightOnly,
    /// One side is a file, the other a folder (or a link).
    TypeMismatch,
    /// Access denied etc.; see `FolderEntry::error`.
    Error,
    /// Not decided yet (content check pending / directory not aggregated yet).
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideInfo {
    pub kind: EntryKind,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    pub modified_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    /// Relative path using `/` separators. Parents are always emitted before their children.
    pub path: String,
    /// Right-side spelling when a case-insensitive match has a different path.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_path: Option<String>,
    /// Last path component.
    pub name: String,
    pub status: EntryStatus,
    pub error: Option<String>,
    pub left: Option<SideInfo>,
    pub right: Option<SideInfo>,
}

/// Status change of an already emitted entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryUpdate {
    pub path: String,
    pub status: EntryStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    ScanLeft,
    ScanRight,
    Compare,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderProgress {
    pub phase: Phase,
    /// Entries scanned so far (scan phases) or files compared so far (compare phase).
    pub done: u64,
    /// Known total; 0 while unknown (scan phases).
    pub total: u64,
}

/// Counts over all emitted entries (folders included).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSummary {
    pub total: u64,
    pub same: u64,
    pub different: u64,
    pub left_only: u64,
    pub right_only: u64,
    pub type_mismatch: u64,
    pub error: u64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FolderEvent {
    Progress(FolderProgress),
    /// New entries (stage 1 verdicts). Entries with `Pending` status are updated later.
    Entries {
        entries: Vec<FolderEntry>,
    },
    /// Verdict changes for entries emitted earlier.
    Updates {
        updates: Vec<EntryUpdate>,
    },
    /// Always the last event, also after cancellation.
    Done {
        summary: FolderSummary,
    },
}

struct Scanned {
    name: String,
    abs: PathBuf,
    info: SideInfo,
    error: Option<String>,
}

fn modified_ms(md: &fs::Metadata) -> Option<i64> {
    let t = md.modified().ok()?;
    Some(match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    })
}

/// std reports `is_symlink()` only for name-surrogate reparse points (symlinks and
/// junctions), so other reparse points (OneDrive placeholders, dedup files, ...) are
/// treated as ordinary files/folders and the loop-safety of links is preserved.
fn kind_of(md: &fs::Metadata) -> EntryKind {
    if md.file_type().is_symlink() {
        EntryKind::Link
    } else if md.is_dir() {
        EntryKind::Dir
    } else {
        EntryKind::File
    }
}

fn make_key(rel: &str, case_insensitive: bool) -> String {
    // `\0` sorts before every other character, so children directly follow their parent.
    let k = rel.replace('/', "\0");
    if case_insensitive {
        k.to_lowercase()
    } else {
        k
    }
}

fn excluded(name: &str, opts: &FolderOptions) -> bool {
    opts.exclude_names.iter().any(|x| {
        if opts.case_insensitive {
            x.to_lowercase() == name.to_lowercase()
        } else {
            x == name
        }
    })
}

/// Recursively scans `root`. Returns (relative path, entry) pairs in discovery order.
fn scan_side(
    root: &Path,
    opts: &FolderOptions,
    cancel: &CancelToken,
    mut progress: impl FnMut(u64),
) -> Result<Vec<(String, Scanned)>> {
    let mut out: Vec<(String, Scanned)> = Vec::new();
    // (absolute dir, relative prefix, index of the dir entry in `out`)
    let mut stack: Vec<(PathBuf, String, Option<usize>)> =
        vec![(root.to_path_buf(), String::new(), None)];
    while let Some((dir, prefix, owner)) = stack.pop() {
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let rd = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) => match owner {
                Some(i) => {
                    out[i].1.error = Some(e.to_string());
                    continue;
                }
                None => return Err(Error::io(dir, e)),
            },
        };
        for item in rd {
            let item = match item {
                Ok(i) => i,
                Err(e) => {
                    if let Some(i) = owner {
                        out[i].1.error = Some(e.to_string());
                    }
                    continue;
                }
            };
            let name = item.file_name().to_string_lossy().into_owned();
            if excluded(&name, opts) {
                continue;
            }
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let abs = item.path();
            let (info, error) = match item.metadata() {
                Ok(md) => {
                    let kind = kind_of(&md);
                    let size = if kind == EntryKind::File { md.len() } else { 0 };
                    (
                        SideInfo {
                            kind,
                            size,
                            modified_ms: modified_ms(&md),
                        },
                        None,
                    )
                }
                Err(e) => (
                    SideInfo {
                        kind: EntryKind::File,
                        size: 0,
                        modified_ms: None,
                    },
                    Some(e.to_string()),
                ),
            };
            let is_dir = info.kind == EntryKind::Dir && error.is_none();
            out.push((
                rel.clone(),
                Scanned {
                    name,
                    abs: abs.clone(),
                    info,
                    error,
                },
            ));
            if is_dir {
                stack.push((abs, rel, Some(out.len() - 1)));
            }
            if out.len().is_multiple_of(1000) {
                progress(out.len() as u64);
            }
        }
    }
    progress(out.len() as u64);
    Ok(out)
}

struct Pair {
    rel: String,
    right_path: Option<String>,
    left: Option<Scanned>,
    right: Option<Scanned>,
}

fn apply_file_filter(map: &mut BTreeMap<String, Pair>, opts: &FolderOptions) {
    let text = opts
        .file_patterns
        .as_deref()
        .unwrap_or_else(|| opts.file_filter.patterns());
    let patterns: Vec<&str> = text
        .split(';')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    if patterns.is_empty() || patterns.contains(&"*") {
        return;
    }
    let patterns: Vec<Vec<char>> = patterns
        .iter()
        .map(|pattern| pattern.chars().collect())
        .collect();
    // Legacy presets were case-insensitive on every platform.
    let insensitive = opts.case_insensitive || opts.file_patterns.is_none();
    let mut included = HashSet::new();
    let mut name = Vec::new();
    for (key, pair) in map.iter() {
        if ![&pair.left, &pair.right].into_iter().flatten().any(|side| {
            if side.error.is_some() {
                return true;
            }
            if side.info.kind == EntryKind::Dir {
                return false;
            }
            name.clear();
            name.extend(side.name.chars());
            patterns
                .iter()
                .any(|pattern| wildcard_matches(pattern, &name, insensitive))
        }) {
            continue;
        }
        included.insert(key.clone());
        // Preserve ancestors on both sides, including file/directory mismatches.
        let mut path = pair.rel.as_str();
        while let Some((parent, _)) = path.rsplit_once('/') {
            if !included.insert(make_key(parent, opts.case_insensitive)) {
                break;
            }
            path = parent;
        }
    }
    map.retain(|key, _| included.contains(key));
}

fn same_mtime(a: &SideInfo, b: &SideInfo, tol: u64) -> bool {
    match (a.modified_ms, b.modified_ms) {
        (Some(x), Some(y)) => x.abs_diff(y) <= tol,
        _ => false,
    }
}

/// Stage 1 verdict for a pair.
fn quick_verdict(p: &Pair, opts: &FolderOptions) -> (EntryStatus, Option<String>) {
    let err = |s: &Scanned| s.error.clone();
    match (&p.left, &p.right) {
        (Some(l), None) => match err(l) {
            Some(e) => (EntryStatus::Error, Some(e)),
            None => (EntryStatus::LeftOnly, None),
        },
        (None, Some(r)) => match err(r) {
            Some(e) => (EntryStatus::Error, Some(e)),
            None => (EntryStatus::RightOnly, None),
        },
        (Some(l), Some(r)) => {
            if let Some(e) = err(l).or_else(|| err(r)) {
                return (EntryStatus::Error, Some(e));
            }
            use EntryKind::*;
            match (l.info.kind, r.info.kind) {
                (Dir, Dir) => (EntryStatus::Pending, None),
                (File, File) => {
                    if l.info.size != r.info.size {
                        (EntryStatus::Different, None)
                    } else if l.info.size == 0 {
                        (EntryStatus::Same, None)
                    } else if opts.compare_contents {
                        // Content mode: equal size is never enough, always read the bytes.
                        (EntryStatus::Pending, None)
                    } else if same_mtime(&l.info, &r.info, opts.mtime_tolerance_ms) {
                        // Quick mode: size + mtime decide.
                        (EntryStatus::Same, None)
                    } else {
                        (EntryStatus::Different, None)
                    }
                }
                (Link, Link) => {
                    let (a, b) = (fs::read_link(&l.abs), fs::read_link(&r.abs));
                    match (a, b) {
                        (Ok(a), Ok(b)) if a == b => (EntryStatus::Same, None),
                        _ => (EntryStatus::Different, None),
                    }
                }
                _ => (EntryStatus::TypeMismatch, None),
            }
        }
        (None, None) => unreachable!(),
    }
}

fn fill(r: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

/// Streaming byte comparison with early exit. Checks `cancel` between chunks.
pub fn files_identical(a: &Path, b: &Path, cancel: &CancelToken) -> Result<bool> {
    const CHUNK: usize = 64 * 1024;
    let mut fa = File::open(a).map_err(|e| Error::io(a, e))?;
    let mut fb = File::open(b).map_err(|e| Error::io(b, e))?;
    let (mut ba, mut bb) = (vec![0u8; CHUNK], vec![0u8; CHUNK]);
    loop {
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let na = fill(&mut fa, &mut ba).map_err(|e| Error::io(a, e))?;
        let nb = fill(&mut fb, &mut bb).map_err(|e| Error::io(b, e))?;
        if na != nb || ba[..na] != bb[..nb] {
            return Ok(false);
        }
        if na == 0 {
            return Ok(true);
        }
    }
}

/// Runs a folder comparison, streaming events to `on_event` (called on the calling thread).
///
/// Returns the final summary (also sent as the last `Done` event). On cancellation the
/// summary has `cancelled: true` and remaining `Pending` entries are left undecided.
/// Fails only if a root folder cannot be read.
pub fn compare_folders(
    left: &Path,
    right: &Path,
    opts: &FolderOptions,
    cancel: &CancelToken,
    on_event: &mut dyn FnMut(FolderEvent),
) -> Result<FolderSummary> {
    let batch = opts.batch_size.max(1);
    let mut summary = FolderSummary::default();

    // Stage 1: scan.
    let scanned = scan_side(left, opts, cancel, |n| {
        on_event(FolderEvent::Progress(FolderProgress {
            phase: Phase::ScanLeft,
            done: n,
            total: 0,
        }))
    })
    .and_then(|l| {
        scan_side(right, opts, cancel, |n| {
            on_event(FolderEvent::Progress(FolderProgress {
                phase: Phase::ScanRight,
                done: n,
                total: 0,
            }))
        })
        .map(|r| (l, r))
    });
    let (scanned_l, scanned_r) = match scanned {
        Ok(v) => v,
        Err(Error::Cancelled) => {
            summary.cancelled = true;
            on_event(FolderEvent::Done {
                summary: summary.clone(),
            });
            return Ok(summary);
        }
        Err(e) => return Err(e),
    };

    // Stage 2: pair. Two names on one side that differ only by case (A.txt and a.txt) collide
    // under case-insensitive pairing; the later one is kept as a separate `Error` entry so
    // nothing is silently dropped.
    let mut map: BTreeMap<String, Pair> = BTreeMap::new();
    for (is_left, scanned) in [(true, scanned_l), (false, scanned_r)] {
        for (rel, mut s) in scanned {
            let mut key = make_key(&rel, opts.case_insensitive);
            let taken = map.get(&key).is_some_and(|p| {
                if is_left {
                    p.left.is_some()
                } else {
                    p.right.is_some()
                }
            });
            if taken {
                s.error.get_or_insert_with(|| {
                    "another entry in the same folder differs only by letter case".to_string()
                });
                // `\u{1}` sorts after `\0`, so the duplicate never separates a folder from its children.
                key = format!("{key}\u{1}{rel}");
            }
            let pair = map.entry(key).or_insert_with(|| Pair {
                rel: rel.clone(),
                right_path: None,
                left: None,
                right: None,
            });
            if is_left {
                pair.left = Some(s);
            } else {
                if pair.rel != rel {
                    pair.right_path = Some(rel);
                }
                pair.right = Some(s);
            }
        }
    }

    apply_file_filter(&mut map, opts);

    // Stage 3: quick verdicts, streamed in batches.
    let mut entries: Vec<FolderEntry> = Vec::with_capacity(map.len());
    let mut index: HashMap<String, usize> = HashMap::with_capacity(map.len());
    let mut pending_files: Vec<usize> = Vec::new();
    let mut abs_paths: Vec<Option<(PathBuf, PathBuf)>> = Vec::with_capacity(map.len());
    let mut sent = 0usize;
    for (key, p) in map {
        let (status, error) = quick_verdict(&p, opts);
        let i = entries.len();
        let both_files = matches!((&p.left, &p.right), (Some(l), Some(r))
            if l.info.kind == EntryKind::File && r.info.kind == EntryKind::File);
        if status == EntryStatus::Pending && both_files {
            pending_files.push(i);
            let (l, r) = (p.left.as_ref().unwrap(), p.right.as_ref().unwrap());
            abs_paths.push(Some((l.abs.clone(), r.abs.clone())));
        } else {
            abs_paths.push(None);
        }
        let name = p
            .left
            .as_ref()
            .or(p.right.as_ref())
            .map(|s| s.name.clone())
            .unwrap_or_default();
        entries.push(FolderEntry {
            path: p.rel,
            right_path: p.right_path,
            name,
            status,
            error,
            left: p.left.map(|s| s.info),
            right: p.right.map(|s| s.info),
        });
        index.insert(key, i);
        if entries.len() - sent >= batch {
            on_event(FolderEvent::Entries {
                entries: entries[sent..].to_vec(),
            });
            sent = entries.len();
        }
    }
    if sent < entries.len() {
        on_event(FolderEvent::Entries {
            entries: entries[sent..].to_vec(),
        });
    }

    // Stage 4: content verdicts.
    let total = pending_files.len() as u64;
    let mut done = 0u64;
    let mut updates: Vec<EntryUpdate> = Vec::new();
    let mut was_cancelled = cancel.is_cancelled();
    if total > 0 && !was_cancelled {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(opts.threads.clamp(1, 16))
            .build()
            .map_err(|e| Error::io(left, std::io::Error::other(e.to_string())))?;
        for chunk in pending_files.chunks(32) {
            if cancel.is_cancelled() {
                was_cancelled = true;
                break;
            }
            let results: Vec<(usize, Result<bool>)> = pool.install(|| {
                chunk
                    .par_iter()
                    .map(|&i| {
                        let (a, b) = abs_paths[i].as_ref().unwrap();
                        (i, files_identical(a, b, cancel))
                    })
                    .collect()
            });
            let mut completed = 0u64;
            for (i, res) in results {
                let (status, error) = match res {
                    Ok(true) => (EntryStatus::Same, None),
                    Ok(false) => (EntryStatus::Different, None),
                    Err(Error::Cancelled) => {
                        was_cancelled = true;
                        continue;
                    }
                    Err(e) => (EntryStatus::Error, Some(e.to_string())),
                };
                completed += 1;
                entries[i].status = status;
                entries[i].error = error.clone();
                updates.push(EntryUpdate {
                    path: entries[i].path.clone(),
                    status,
                    error,
                });
            }
            done += completed;
            on_event(FolderEvent::Progress(FolderProgress {
                phase: Phase::Compare,
                done,
                total,
            }));
            if updates.len() >= batch {
                on_event(FolderEvent::Updates {
                    updates: std::mem::take(&mut updates),
                });
            }
            if was_cancelled {
                break;
            }
        }
    }

    // Stage 5: aggregate directories (only when everything was decided).
    if !was_cancelled {
        for i in 0..entries.len() {
            if entries[i].status == EntryStatus::Same {
                continue;
            }
            // Mark every both-sided ancestor folder as different.
            let mut key = make_key(&entries[i].path, opts.case_insensitive);
            while let Some(pos) = key.rfind('\0') {
                key.truncate(pos);
                if let Some(&pi) = index.get(&key) {
                    if entries[pi].status == EntryStatus::Pending {
                        entries[pi].status = EntryStatus::Different;
                    }
                }
            }
        }
        for &i in index.values() {
            let e = &mut entries[i];
            if e.status == EntryStatus::Pending {
                e.status = EntryStatus::Same;
            }
        }
        // Directory updates (both-sided folders were emitted as Pending).
        for e in &entries {
            if matches!((&e.left, &e.right), (Some(l), Some(r)) if l.kind == EntryKind::Dir && r.kind == EntryKind::Dir)
                && e.error.is_none()
            {
                updates.push(EntryUpdate {
                    path: e.path.clone(),
                    status: e.status,
                    error: None,
                });
            }
        }
    }
    while !updates.is_empty() {
        let rest = updates.split_off(updates.len().min(batch));
        on_event(FolderEvent::Updates {
            updates: std::mem::replace(&mut updates, rest),
        });
    }

    for e in &entries {
        summary.total += 1;
        match e.status {
            EntryStatus::Same => summary.same += 1,
            EntryStatus::Different => summary.different += 1,
            EntryStatus::LeftOnly => summary.left_only += 1,
            EntryStatus::RightOnly => summary.right_only += 1,
            EntryStatus::TypeMismatch => summary.type_mismatch += 1,
            EntryStatus::Error => summary.error += 1,
            EntryStatus::Pending => {}
        }
    }
    summary.cancelled = was_cancelled;
    on_event(FolderEvent::Done {
        summary: summary.clone(),
    });
    Ok(summary)
}

/// Runs a full comparison and returns the final entries (events applied). Handy for tests,
/// CLI output and small folders.
pub fn compare_folders_collect(
    left: &Path,
    right: &Path,
    opts: &FolderOptions,
    cancel: &CancelToken,
) -> Result<(Vec<FolderEntry>, FolderSummary)> {
    let mut entries: Vec<FolderEntry> = Vec::new();
    let mut by_path: HashMap<String, usize> = HashMap::new();
    let summary = compare_folders(left, right, opts, cancel, &mut |ev| match ev {
        FolderEvent::Entries { entries: new } => {
            for e in new {
                by_path.insert(e.path.clone(), entries.len());
                entries.push(e);
            }
        }
        FolderEvent::Updates { updates } => {
            for u in updates {
                if let Some(&i) = by_path.get(&u.path) {
                    entries[i].status = u.status;
                    entries[i].error = u.error;
                }
            }
        }
        _ => {}
    })?;
    Ok((entries, summary))
}
