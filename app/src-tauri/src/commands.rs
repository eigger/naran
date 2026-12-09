//! Tauri commands (frontend -> backend) per docs/03-architecture.md.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use naran_core::folder::{self, CancelToken, FolderEvent, FolderOptions};
use naran_core::io::{self, EolRun, FileContent, LineEnding};
use naran_core::text_diff::{self, DiffOptions, DiffStats};
use naran_core::Error;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::cli::{self, OpenRequest, RequestKind};
use crate::finder;
use crate::recent::{self, RecentEntry, RecentKind};
use crate::settings::{self, Settings};
use crate::watcher::FileWatcher;

/// Minimum spacing between `folder-progress` events.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(60);

/// Requests waiting for the UI. Until the UI has called `take_initial_requests` (and thereby
/// registered its `open-request` listener) nothing is emitted: requests are queued instead.
#[derive(Default)]
struct Inbox {
    ready: bool,
    queue: Vec<OpenRequest>,
}

#[derive(Default)]
pub struct AppState {
    jobs: Mutex<HashMap<u64, CancelToken>>,
    next_job: AtomicU64,
    inbox: Mutex<Inbox>,
}

impl AppState {
    pub fn with_initial(initial: Vec<OpenRequest>) -> Self {
        Self {
            inbox: Mutex::new(Inbox {
                ready: false,
                queue: initial,
            }),
            ..Default::default()
        }
    }

    /// Called for requests forwarded by a second launch. Returns the request back when the UI
    /// is ready to receive it as an event; otherwise it is queued for `take_initial_requests`.
    pub fn queue_or_emit(&self, req: OpenRequest) -> Option<OpenRequest> {
        let mut inbox = self.inbox.lock().unwrap();
        if inbox.ready {
            Some(req)
        } else {
            inbox.queue.push(req);
            None
        }
    }

    /// Hands over everything queued so far and marks the UI ready, atomically.
    pub fn take_queued(&self) -> Vec<OpenRequest> {
        let mut inbox = self.inbox.lock().unwrap();
        inbox.ready = true;
        std::mem::take(&mut inbox.queue)
    }
}

/// Runs blocking work off the async runtime's worker threads.
async fn blocking<T, F>(f: F) -> Result<T, Error>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, Error> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|_| {
            Err(Error::Io {
                path: PathBuf::new(),
                source: std::io::Error::other("background task panicked"),
            })
        })
}

#[tauri::command]
pub async fn open_file(path: String, encoding: Option<String>) -> Result<FileContent, Error> {
    blocking(move || match encoding {
        Some(enc) => io::read_file_as(&path, &enc),
        None => io::read_file(&path),
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_file(
    path: String,
    text: String,
    encoding: String,
    bom: bool,
    line_ending: LineEnding,
    line_ending_runs: Option<Vec<EolRun>>,
    expected_fingerprint: Option<String>,
) -> Result<io::SaveOutcome, Error> {
    blocking(move || {
        io::save_file_checked(
            Path::new(&path),
            &text,
            &encoding,
            bom,
            line_ending,
            line_ending_runs.as_deref(),
            expected_fingerprint.as_deref().unwrap_or(""),
        )
    })
    .await
}

/// SHA-256 of the file's bytes as `FileContent::fingerprint` reports it, or "missing" when the
/// file does not exist. Lets the UI tell a real external change from its own save.
#[tauri::command]
pub async fn file_fingerprint(app: AppHandle, path: String) -> Result<String, Error> {
    blocking(move || app.state::<FileWatcher>().fingerprint(&path)).await
}

/// Sets the files watched for external changes on behalf of a tab (empty list: stop watching).
/// `seq` grows with every call of a tab so calls that run out of order cannot undo newer ones.
/// Runs on the blocking pool: registering a path on a slow or disconnected drive can take long.
#[tauri::command]
pub async fn watch_files(
    app: AppHandle,
    tab_id: String,
    seq: u64,
    paths: Vec<String>,
) -> Result<(), Error> {
    blocking(move || {
        let watcher = app.state::<FileWatcher>();
        watcher.set_paths(&app, &tab_id, seq, paths);
        Ok(())
    })
    .await
}

/// Stops all file watching; called when the UI (re)starts.
#[tauri::command]
pub async fn clear_file_watches(app: AppHandle) -> Result<(), Error> {
    blocking(move || {
        app.state::<FileWatcher>().clear();
        Ok(())
    })
    .await
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CompareOptions {
    pub left_encoding: Option<String>,
    pub right_encoding: Option<String>,
    /// Ignore whitespace / case / blank lines (`ignoreWhitespace`, `ignoreCase`,
    /// `ignoreBlankLines`). Only the diff is affected, never the returned texts.
    #[serde(flatten)]
    pub diff: DiffOptions,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    pub left: FileContent,
    pub right: FileContent,
    /// Flat `[a_start, a_end, b_start, b_end, ...]` line ranges, 0-based, end exclusive.
    pub hunks: Vec<u32>,
    pub stats: DiffStats,
    /// Only for binary files: whether the bytes are identical.
    pub identical: Option<bool>,
}

#[tauri::command]
pub async fn open_compare(
    left: String,
    right: String,
    options: Option<CompareOptions>,
) -> Result<CompareResult, Error> {
    blocking(move || {
        let opts = options.unwrap_or_default();
        let l = match &opts.left_encoding {
            Some(enc) => io::read_file_as(&left, enc)?,
            None => io::read_file(&left)?,
        };
        let r = match &opts.right_encoding {
            Some(enc) => io::read_file_as(&right, enc)?,
            None => io::read_file(&right)?,
        };
        if l.is_binary || r.is_binary {
            let identical =
                folder::files_identical(Path::new(&left), Path::new(&right), &CancelToken::new())
                    .ok();
            return Ok(CompareResult {
                left: l,
                right: r,
                hunks: Vec::new(),
                stats: DiffStats::default(),
                identical,
            });
        }
        let d = text_diff::diff_lines_with(&l.text, &r.text, &opts.diff);
        Ok(CompareResult {
            left: l,
            right: r,
            hunks: d.to_flat(),
            stats: d.stats,
            identical: None,
        })
    })
    .await
}

/// Re-diffs edited texts (used when switching view mode or pressing F5 after edits).
#[tauri::command]
pub async fn diff_text(
    left: String,
    right: String,
    options: Option<DiffOptions>,
) -> Result<Vec<u32>, Error> {
    let options = options.unwrap_or_default();
    blocking(move || Ok(text_diff::diff_lines_flat_with(&left, &right, &options))).await
}

/// Decides whether two paths are files, folders, or an invalid combination.
#[tauri::command]
pub async fn classify_paths(left: String, right: String) -> Result<OpenRequest, Error> {
    blocking(move || {
        let cwd = std::env::current_dir().unwrap_or_default();
        Ok(cli::classify(&left, &right, &cwd))
    })
    .await
}

/// Requests queued before the UI was ready (first launch, or a second launch during startup).
/// The UI must register its `open-request` listener BEFORE calling this: from here on new
/// requests are delivered as events.
#[tauri::command]
pub fn take_initial_requests(state: State<'_, AppState>) -> Vec<OpenRequest> {
    state.take_queued()
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct JobEvent<'a, T: Serialize> {
    job_id: u64,
    #[serde(flatten)]
    event: &'a T,
}

#[tauri::command]
pub fn compare_folders(
    app: AppHandle,
    state: State<'_, AppState>,
    left: String,
    right: String,
    options: Option<FolderOptions>,
) -> Result<u64, Error> {
    for p in [&left, &right] {
        if !Path::new(p).is_dir() {
            return Err(Error::Io {
                path: PathBuf::from(p),
                source: std::io::Error::new(std::io::ErrorKind::NotFound, "not a folder"),
            });
        }
    }
    let job_id = state.next_job.fetch_add(1, Ordering::Relaxed) + 1;
    let cancel = CancelToken::new();
    state.jobs.lock().unwrap().insert(job_id, cancel.clone());
    let opts = options.unwrap_or_default();

    std::thread::Builder::new()
        .name(format!("folder-job-{job_id}"))
        .spawn(move || {
            let mut last_progress: Option<Instant> = None;
            let mut on_event = |ev: FolderEvent| match &ev {
                FolderEvent::Progress(p) => {
                    let due = last_progress.is_none_or(|t| t.elapsed() >= PROGRESS_INTERVAL);
                    if due {
                        last_progress = Some(Instant::now());
                        let _ = app.emit("folder-progress", JobEvent { job_id, event: p });
                    }
                }
                other => {
                    let _ = app.emit("folder-result", JobEvent { job_id, event: other });
                }
            };
            let result = folder::compare_folders(
                Path::new(&left),
                Path::new(&right),
                &opts,
                &cancel,
                &mut on_event,
            );
            if let Err(e) = result {
                let _ = app.emit(
                    "folder-result",
                    serde_json::json!({ "jobId": job_id, "type": "failed", "message": e.to_string() }),
                );
            }
            if let Some(state) = tauri::Manager::try_state::<AppState>(&app) {
                state.jobs.lock().unwrap().remove(&job_id);
            }
        })
        .map_err(|e| Error::Io {
            path: PathBuf::new(),
            source: e,
        })?;
    Ok(job_id)
}

#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, job_id: u64) -> bool {
    match state.jobs.lock().unwrap().get(&job_id) {
        Some(token) => {
            token.cancel();
            true
        }
        None => false,
    }
}

#[tauri::command]
pub async fn open_folder_window(left: String, right: String) -> Result<(), Error> {
    blocking(move || {
        let req = cli::classify(left, right, &std::env::current_dir().unwrap_or_default());
        if req.kind != RequestKind::Folder {
            return Err(Error::Io {
                path: PathBuf::from(req.left),
                source: std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "expected two folders",
                ),
            });
        }
        crate::launch_folder(&req).map_err(|source| Error::Io {
            path: PathBuf::from(req.left),
            source,
        })
    })
    .await
}

#[tauri::command]
pub async fn get_settings() -> Result<Settings, Error> {
    blocking(|| Ok(settings::load())).await
}

#[tauri::command]
pub async fn set_settings(
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<Settings, Error> {
    blocking(move || settings::update(patch)).await
}

#[tauri::command]
pub async fn get_recent() -> Result<Vec<RecentEntry>, Error> {
    blocking(recent::list).await
}

/// Which of the given paths exist (a separate call so a slow drive never delays the list).
#[tauri::command]
pub async fn paths_exist(paths: Vec<String>) -> Result<Vec<bool>, Error> {
    blocking(move || Ok(recent::existing(paths))).await
}

#[tauri::command]
pub async fn record_recent(kind: RecentKind, left: String, right: String) -> Result<(), Error> {
    blocking(move || recent::record(kind, left, right)).await
}

#[tauri::command]
pub async fn remove_recent(kind: RecentKind, left: String, right: String) -> Result<(), Error> {
    blocking(move || recent::remove_entry(kind, left, right)).await
}

#[tauri::command]
pub async fn clear_recent() -> Result<(), Error> {
    blocking(recent::clear).await
}

/// Runs blocking work whose error is a plain message for the UI.
async fn blocking_message<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|_| Err("background task panicked".into()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinderStatus {
    installed: bool,
}

/// macOS only: whether the Finder Quick Action for this app binary is installed.
#[tauri::command]
pub async fn finder_action_status() -> Result<FinderStatus, String> {
    blocking_message(|| finder::status().map(|installed| FinderStatus { installed })).await
}

/// macOS only: writes the Quick Action into `~/Library/Services` in the given UI language.
#[tauri::command]
pub async fn install_finder_action(language: String) -> Result<(), String> {
    blocking_message(move || finder::install(&language)).await
}

/// macOS only: removes the Quick Action (both language names).
#[tauri::command]
pub async fn uninstall_finder_action() -> Result<(), String> {
    blocking_message(finder::uninstall).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use naran_core::folder::{FolderProgress, FolderSummary, Phase};

    #[test]
    fn requests_are_queued_until_the_ui_takes_them() {
        let req = |l: &str| OpenRequest {
            kind: cli::RequestKind::Single,
            left: l.into(),
            right: String::new(),
        };
        let state = AppState::with_initial(vec![req("first")]);
        // Second launch during startup: queued, not emitted.
        assert!(state.queue_or_emit(req("second")).is_none());
        let taken = state.take_queued();
        assert_eq!(
            taken.iter().map(|r| r.left.as_str()).collect::<Vec<_>>(),
            ["first", "second"]
        );
        // After the UI is ready, requests are emitted as events.
        assert_eq!(
            state.queue_or_emit(req("third")).map(|r| r.left),
            Some("third".into())
        );
        assert!(state.take_queued().is_empty());
    }

    #[test]
    fn compare_options_read_diff_flags_next_to_encodings() {
        let json = r#"{"leftEncoding": "EUC-KR", "ignoreCase": true, "ignoreBlankLines": true}"#;
        let o: CompareOptions = serde_json::from_str(json).unwrap();
        assert_eq!(o.left_encoding.as_deref(), Some("EUC-KR"));
        assert!(o.diff.ignore_case && o.diff.ignore_blank_lines && !o.diff.ignore_whitespace);
        let none: CompareOptions = serde_json::from_str("{}").unwrap();
        assert!(none.diff.is_default());
    }

    #[test]
    fn job_events_serialize_flat_with_job_id() {
        let done = FolderEvent::Done {
            summary: FolderSummary::default(),
        };
        let v = serde_json::to_value(JobEvent {
            job_id: 3,
            event: &done,
        })
        .unwrap();
        assert_eq!(v["jobId"], 3);
        assert_eq!(v["type"], "done");
        assert_eq!(v["summary"]["total"], 0);

        let p = FolderProgress {
            phase: Phase::ScanLeft,
            done: 5,
            total: 0,
        };
        let v = serde_json::to_value(JobEvent {
            job_id: 3,
            event: &p,
        })
        .unwrap();
        assert_eq!(v["phase"], "scanLeft");
        assert_eq!(v["done"], 5);
    }
}
