//! Background watcher for files open in compare tabs (see `naran_core::watch`).
//!
//! The UI registers the paths of each file tab with `watch_files`. The parent directories of
//! those files are watched (non-recursively) with the `notify` crate, so files replaced by a
//! rename (atomic saves) are noticed. An event is only a hint: the worker thread then re-reads
//! the files' stamps and emits `file-changed` once a changed stamp has settled. The event carries
//! only the path; the UI decides whether it matters by comparing the file's fingerprint with the
//! one it already knows, which is also how Naran's own saves are ignored.
//!
//! Where notifications are unavailable or unwanted (registration failed, backend error, and on
//! Windows removable and network drives) the worker polls the stamps every 500 ms instead; with a
//! working backend it still re-checks every few seconds, because some file systems accept a
//! watch but never deliver events. The loop keeps a deadline (`Schedule`) that unrelated events
//! cannot postpone, so a busy folder cannot starve confirmations or the periodic check. Slow
//! paths (a sleeping drive, a slow share) are polled less often, and stat calls on remote paths
//! run on helper threads so an unresponsive share cannot block the loop.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use naran_core::io;
use naran_core::watch::{
    needs_polling, poll_interval, stamp, touches_any, watch_dir, FileStamp, Registry, Schedule,
};
use naran_core::Error;
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// A stamp read slower than this puts the path on a back-off.
const SLOW_STAT: Duration = Duration::from_millis(100);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
/// Minimum spacing of stat probes for a remote path.
const REMOTE_PROBE_INTERVAL: Duration = Duration::from_secs(2);

enum Msg {
    Notify(notify::Result<notify::Event>),
    Wake,
}

/// What the backend needs from the notify watcher (a seam for tests).
trait DirWatcher {
    fn register(&mut self, dir: &Path) -> bool;
    fn unregister(&mut self, dir: &Path);
}

impl DirWatcher for RecommendedWatcher {
    fn register(&mut self, dir: &Path) -> bool {
        self.watch(dir, RecursiveMode::NonRecursive).is_ok()
    }

    fn unregister(&mut self, dir: &Path) {
        let _ = self.unwatch(dir);
    }
}

/// The notify backend and what is registered with it. Locked while (un)registering, which can
/// block on a slow file system, so nothing the poll thread needs lives in here.
struct Backend<W> {
    notifier: Option<W>,
    /// Directories that are registered, or are polled by choice (see `needs_polling`).
    dirs: HashSet<PathBuf>,
    /// Directories without notifications; their files are polled quickly.
    fallback: HashSet<PathBuf>,
    /// Whether a directory is polled by choice (see `needs_polling`), decided once per directory:
    /// the answer can need system calls, and it is used on every poll.
    polling: HashMap<PathBuf, bool>,
}

impl<W> Default for Backend<W> {
    fn default() -> Self {
        Self {
            notifier: None,
            dirs: HashSet::new(),
            fallback: HashSet::new(),
            polling: HashMap::new(),
        }
    }
}

impl<W: DirWatcher> Backend<W> {
    /// Makes the registered directories match `wanted`. A directory whose registration fails is
    /// polled instead and tried again on every later call (it may be recreated or the limit that
    /// blocked it may be gone).
    fn sync(&mut self, wanted: &HashSet<PathBuf>, polling_only: &dyn Fn(&Path) -> bool) {
        let stale: Vec<PathBuf> = self.dirs.difference(wanted).cloned().collect();
        for dir in stale {
            if let Some(notifier) = self.notifier.as_mut() {
                notifier.unregister(&dir);
            }
            self.dirs.remove(&dir);
        }
        self.fallback.retain(|dir| wanted.contains(dir));
        self.polling.retain(|dir, _| wanted.contains(dir));
        let added: Vec<PathBuf> = wanted.difference(&self.dirs).cloned().collect();
        for dir in added {
            let by_choice = *self
                .polling
                .entry(dir.clone())
                .or_insert_with(|| polling_only(&dir));
            if by_choice {
                self.fallback.insert(dir.clone());
                self.dirs.insert(dir);
                continue;
            }
            let registered = self.notifier.as_mut().is_some_and(|n| n.register(&dir));
            if registered {
                self.fallback.remove(&dir);
                self.dirs.insert(dir);
            } else {
                self.fallback.insert(dir);
            }
        }
    }

    /// Drops the registration of directories that are gone (deleted, or removed by the backend)
    /// so that `sync` registers them again when they come back.
    fn drop_matching(&mut self, gone: &dyn Fn(&Path) -> bool) {
        // Directories polled by choice were never registered and may be remote: leave them alone.
        let polled = |d: &Path| self.polling.get(d).copied().unwrap_or(false);
        let lost: Vec<PathBuf> = self
            .dirs
            .iter()
            .filter(|d| !polled(d.as_path()) && gone(d))
            .cloned()
            .collect();
        for dir in lost {
            if let Some(notifier) = self.notifier.as_mut() {
                notifier.unregister(&dir);
            }
            self.dirs.remove(&dir);
            self.fallback.insert(dir);
        }
    }

    fn needs_fast_poll(&self) -> bool {
        self.notifier.is_none() || !self.fallback.is_empty()
    }

    /// The polling decision of every directory decided so far.
    fn decisions(&self) -> HashMap<PathBuf, bool> {
        self.polling.clone()
    }
}

/// Stamps of remote paths, read on helper threads.
#[derive(Default)]
struct Probes {
    results: HashMap<String, FileStamp>,
    /// Whether a probe is running, and when the last one started.
    state: HashMap<String, (bool, Instant)>,
}

#[derive(Default)]
pub struct FileWatcher {
    registry: Mutex<Registry>,
    backend: Mutex<Backend<RecommendedWatcher>>,
    /// Copy of the backend's polling decisions for the poll thread, which must not wait for the
    /// backend lock. A directory missing here has not been decided yet.
    decisions: Mutex<HashMap<PathBuf, bool>>,
    tx: Mutex<Option<Sender<Msg>>>,
    started: OnceLock<()>,
    /// Some directory has no notifications (set after registering).
    fast_poll: AtomicBool,
    /// The backend reported an error at run time; cleared when it delivers events again.
    degraded: AtomicBool,
    /// Fingerprints by path with the stamp they were computed for (see `fingerprint`).
    fingerprints: Mutex<HashMap<String, (FileStamp, String)>>,
    /// Paths not to be stat-ed again before the given time.
    backoff: Mutex<HashMap<String, Instant>>,
    probes: Arc<Mutex<Probes>>,
}

#[derive(Clone, Serialize)]
struct FileChanged {
    path: String,
}

impl FileWatcher {
    fn reg(&self) -> MutexGuard<'_, Registry> {
        self.registry.lock().unwrap()
    }

    /// Replaces the watched paths of a tab (an empty list stops watching for that tab). Does
    /// file system work, so it must run off the UI thread; `seq` orders calls per tab.
    pub fn set_paths(&self, app: &AppHandle, tab_id: &str, seq: u64, paths: Vec<String>) {
        self.start(app);
        let accepted = self.reg().set_paths(tab_id, seq, paths);
        if !accepted {
            return;
        }
        self.sync_backend();
        // Baseline new paths right away: a change before the first poll must not be missed.
        let untracked = self.reg().untracked();
        for path in untracked {
            let now = stamp(Path::new(&path));
            self.reg().baseline(&path, now);
        }
        let watched = self.reg().watched();
        let mut fingerprints = self.fingerprints.lock().unwrap();
        fingerprints.retain(|path, _| watched.contains(path));
        drop(fingerprints);
        let mut backoff = self.backoff.lock().unwrap();
        backoff.retain(|path, _| watched.contains(path));
        drop(backoff);
        let mut probes = self.probes.lock().unwrap();
        probes.results.retain(|path, _| watched.contains(path));
        probes.state.retain(|path, _| watched.contains(path));
        drop(probes);
        self.wake();
    }

    /// Stops watching everything (the UI started or reloaded and renumbers its calls).
    pub fn clear(&self) {
        self.reg().clear();
        self.sync_backend();
        self.fingerprints.lock().unwrap().clear();
        self.backoff.lock().unwrap().clear();
        let mut probes = self.probes.lock().unwrap();
        probes.results.clear();
        probes.state.clear();
    }

    /// SHA-256 fingerprint of the file ("missing" if absent). Hashing is skipped when the file's
    /// stamp equals the one the cached fingerprint was computed for, which keeps the check done
    /// on every window focus cheap. That is only trusted for stamps with a change time: without
    /// one (FAT, exFAT) a rewrite with equal size and modification time would go unnoticed.
    pub fn fingerprint(&self, path: &str) -> Result<String, Error> {
        let now = stamp(Path::new(path));
        if now == FileStamp::Missing {
            return io::file_fingerprint(Path::new(path));
        }
        let cached = self.fingerprints.lock().unwrap().get(path).cloned();
        if let Some((cached_stamp, fp)) = cached {
            if now.has_change_time() && cached_stamp == now {
                return Ok(fp);
            }
        }
        let fp = io::file_fingerprint(Path::new(path))?;
        if self.reg().watched().contains(path) {
            let mut cache = self.fingerprints.lock().unwrap();
            cache.insert(path.to_string(), (now, fp.clone()));
        }
        Ok(fp)
    }

    fn start(&self, app: &AppHandle) {
        self.started.get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            let handler_tx = tx.clone();
            let notifier = RecommendedWatcher::new(
                move |res: notify::Result<notify::Event>| {
                    let _ = handler_tx.send(Msg::Notify(res));
                },
                Config::default(),
            );
            match notifier {
                Ok(notifier) => self.backend.lock().unwrap().notifier = Some(notifier),
                Err(e) => eprintln!("File notifications are unavailable, polling instead: {e}"),
            }
            *self.tx.lock().unwrap() = Some(tx);
            let app = app.clone();
            thread::spawn(move || run(app, rx));
        });
    }

    /// Registers the directories of all watched files with the backend.
    fn sync_backend(&self) {
        let mut backend = self.backend.lock().unwrap();
        // Read after taking the backend lock so concurrent calls cannot apply stale directories.
        let wanted = self.reg().watched_dirs();
        backend.sync(&wanted, &needs_polling);
        self.publish(&backend);
    }

    fn publish(&self, backend: &Backend<RecommendedWatcher>) {
        let fast = backend.needs_fast_poll();
        self.fast_poll.store(fast, Ordering::Relaxed);
        *self.decisions.lock().unwrap() = backend.decisions();
    }

    /// Forgets directories that vanished and registers the ones that are due again. Never waits
    /// for a registration in progress (that can block on a slow drive): the loop must keep going.
    fn refresh_dirs(&self, gone: &dyn Fn(&Path) -> bool) {
        let Ok(mut backend) = self.backend.try_lock() else {
            return;
        };
        backend.drop_matching(gone);
        let wanted = self.reg().watched_dirs();
        backend.sync(&wanted, &needs_polling);
        self.publish(&backend);
    }

    fn wake(&self) {
        if let Some(tx) = self.tx.lock().unwrap().as_ref() {
            let _ = tx.send(Msg::Wake);
        }
    }

    /// How long to wait after a poll before the next one.
    fn next_interval(&self) -> Duration {
        let fast = self.fast_poll.load(Ordering::Relaxed);
        let degraded = self.degraded.load(Ordering::Relaxed);
        let pending = self.reg().has_pending();
        poll_interval(pending, fast || degraded)
    }

    /// Whether a backend event may concern a watched file.
    fn is_relevant(&self, event: &notify::Event) -> bool {
        // Reading a file (which Naran does itself) produces access events.
        if matches!(event.kind, EventKind::Access(_)) {
            return false;
        }
        if event.need_rescan() {
            return true;
        }
        let watched: Vec<PathBuf> = self.reg().watched().iter().map(PathBuf::from).collect();
        touches_any(&event.paths, &watched)
    }

    /// The stamp of a remote path as of the last finished probe. The probe itself runs on a
    /// helper thread (an unresponsive share can block a stat for the SMB timeout), so the result
    /// lags one round and a hung share only ever costs one parked thread per path.
    fn probe_remote(&self, path: &str) -> Option<FileStamp> {
        let mut probes = self.probes.lock().unwrap();
        let done = probes.results.remove(path);
        let due = match probes.state.get(path) {
            Some((running, started)) => !running && started.elapsed() >= REMOTE_PROBE_INTERVAL,
            None => true,
        };
        if due {
            probes
                .state
                .insert(path.to_string(), (true, Instant::now()));
            let shared = Arc::clone(&self.probes);
            let owned = path.to_string();
            thread::spawn(move || {
                let now = stamp(Path::new(&owned));
                let mut probes = shared.lock().unwrap();
                probes.results.insert(owned.clone(), now);
                probes.state.insert(owned, (false, Instant::now()));
            });
        }
        done
    }

    /// One round: reads the stamps of the watched files and returns the paths that changed.
    fn poll(&self) -> Vec<String> {
        // Read the file system without holding the registry lock.
        let watched = self.reg().watched();
        let decisions = self.decisions.lock().unwrap().clone();
        let mut stamps = Vec::new();
        for path in watched {
            // Not decided yet (set_paths ran, sync has not): the next round knows. Reading the
            // file here could block the loop on a remote path.
            let Some(remote) = decisions.get(&watch_dir(Path::new(&path))) else {
                continue;
            };
            if *remote {
                if let Some(now) = self.probe_remote(&path) {
                    stamps.push((path, now));
                }
                continue;
            }
            let started = Instant::now();
            let until = self.backoff.lock().unwrap().get(&path).copied();
            if until.is_some_and(|until| until > started) {
                continue;
            }
            let now = stamp(Path::new(&path));
            let took = started.elapsed();
            let mut backoff = self.backoff.lock().unwrap();
            if took > SLOW_STAT {
                backoff.insert(path.clone(), Instant::now() + (took * 20).min(MAX_BACKOFF));
            } else {
                backoff.remove(&path);
            }
            drop(backoff);
            stamps.push((path, now));
        }
        self.reg().apply(stamps)
    }
}

/// Most messages handled before the next poll; the rest waits for the following round.
const MAX_BATCH: usize = 256;

/// What a batch of messages found out about the watched directories.
#[derive(Default)]
struct Batch {
    /// Paths reported as removed.
    removed: Vec<PathBuf>,
    /// The backend failed: check which directories still exist.
    recheck: bool,
}

fn handle(watcher: &FileWatcher, schedule: &mut Schedule, batch: &mut Batch, msg: Msg) {
    match msg {
        Msg::Notify(Ok(event)) => {
            // Events prove that the backend works again.
            watcher.degraded.store(false, Ordering::Relaxed);
            if matches!(event.kind, EventKind::Remove(_)) {
                batch.removed.extend(event.paths.iter().cloned());
            }
            // Unrelated events change nothing: the deadline stays where it is.
            if watcher.is_relevant(&event) {
                schedule.poll_soon(Instant::now());
            }
        }
        Msg::Notify(Err(e)) => {
            eprintln!("File watcher error, polling instead: {e}");
            watcher.degraded.store(true, Ordering::Relaxed);
            batch.recheck = true;
            schedule.poll_soon(Instant::now());
        }
        Msg::Wake => schedule.poll_soon(Instant::now()),
    }
}

fn run(app: AppHandle, rx: mpsc::Receiver<Msg>) {
    let mut schedule = Schedule::new(Instant::now());
    loop {
        let watcher = app.state::<FileWatcher>();
        match rx.recv_timeout(schedule.wait(Instant::now())) {
            Ok(msg) => {
                let mut batch = Batch::default();
                handle(&watcher, &mut schedule, &mut batch, msg);
                // One round answers a whole burst of events.
                for _ in 0..MAX_BATCH {
                    let Ok(msg) = rx.try_recv() else {
                        break;
                    };
                    handle(&watcher, &mut schedule, &mut batch, msg);
                }
                if !batch.removed.is_empty() || batch.recheck {
                    watcher.refresh_dirs(&|dir| {
                        batch.removed.iter().any(|p| p.as_path() == dir)
                            || (batch.recheck && !dir.is_dir())
                    });
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if !schedule.due(Instant::now()) {
            continue;
        }
        for path in watcher.poll() {
            let _ = app.emit("file-changed", FileChanged { path });
        }
        // Folders that were deleted and recreated, or that could not be registered before.
        watcher.refresh_dirs(&|dir| !dir.is_dir());
        schedule.polled(Instant::now(), watcher.next_interval());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fake {
        accept: bool,
        watching: HashSet<PathBuf>,
    }

    impl DirWatcher for Fake {
        fn register(&mut self, dir: &Path) -> bool {
            if self.accept {
                self.watching.insert(dir.to_path_buf());
            }
            self.accept
        }

        fn unregister(&mut self, dir: &Path) {
            self.watching.remove(dir);
        }
    }

    fn backend(accept: bool) -> Backend<Fake> {
        Backend {
            notifier: Some(Fake {
                accept,
                watching: HashSet::new(),
            }),
            ..Backend::default()
        }
    }

    fn dirs(names: &[&str]) -> HashSet<PathBuf> {
        names.iter().map(PathBuf::from).collect()
    }

    fn never(_: &Path) -> bool {
        false
    }

    fn watching(b: &Backend<Fake>) -> &HashSet<PathBuf> {
        &b.notifier.as_ref().unwrap().watching
    }

    #[test]
    fn registers_wanted_directories_and_unregisters_the_rest() {
        let mut b = backend(true);
        b.sync(&dirs(&["/a", "/b"]), &never);
        assert_eq!(watching(&b), &dirs(&["/a", "/b"]));
        assert!(!b.needs_fast_poll());
        b.sync(&dirs(&["/b"]), &never);
        assert_eq!(watching(&b), &dirs(&["/b"]));
    }

    #[test]
    fn failed_registration_falls_back_to_polling_and_is_retried() {
        let mut b = backend(false);
        b.sync(&dirs(&["/a"]), &never);
        assert!(b.needs_fast_poll());
        assert!(watching(&b).is_empty());
        // Whatever blocked the registration is gone: the next sync registers it.
        b.notifier.as_mut().unwrap().accept = true;
        b.sync(&dirs(&["/a"]), &never);
        assert_eq!(watching(&b), &dirs(&["/a"]));
        assert!(!b.needs_fast_poll());
    }

    #[test]
    fn without_a_backend_everything_is_polled() {
        let mut b: Backend<Fake> = Backend::default();
        assert!(b.needs_fast_poll());
        b.sync(&dirs(&["/a"]), &never);
        assert!(b.fallback.contains(Path::new("/a")));
    }

    #[test]
    fn directories_that_need_polling_are_never_registered() {
        let mut b = backend(true);
        b.sync(&dirs(&["/net", "/local"]), &|d| d == Path::new("/net"));
        assert_eq!(watching(&b), &dirs(&["/local"]));
        assert!(b.needs_fast_poll());
        // They stay polled without being retried against the notify backend.
        b.sync(&dirs(&["/net", "/local"]), &|d| d == Path::new("/net"));
        assert_eq!(watching(&b), &dirs(&["/local"]));
        b.sync(&dirs(&["/local"]), &never);
        assert!(!b.needs_fast_poll());
    }

    #[test]
    fn a_deleted_directory_is_registered_again_when_it_comes_back() {
        let mut b = backend(true);
        b.sync(&dirs(&["/a", "/b"]), &never);
        b.drop_matching(&|d| d == Path::new("/a"));
        assert_eq!(watching(&b), &dirs(&["/b"]));
        assert!(b.needs_fast_poll(), "polled while it is gone");
        // It is recreated and cannot be registered yet, then can.
        b.notifier.as_mut().unwrap().accept = false;
        b.sync(&dirs(&["/a", "/b"]), &never);
        assert!(b.needs_fast_poll());
        b.notifier.as_mut().unwrap().accept = true;
        b.sync(&dirs(&["/a", "/b"]), &never);
        assert_eq!(watching(&b), &dirs(&["/a", "/b"]));
        assert!(!b.needs_fast_poll());
    }

    #[test]
    fn the_polling_decision_is_made_once_per_directory() {
        let calls = std::cell::Cell::new(0);
        let polling_only = |d: &Path| {
            calls.set(calls.get() + 1);
            d == Path::new("/net")
        };
        // /net is polled by choice, /local fails to register and is retried on every sync.
        let mut b = backend(false);
        for _ in 0..3 {
            b.sync(&dirs(&["/net", "/local"]), &polling_only);
        }
        assert_eq!(calls.get(), 2);
        assert_eq!(b.decisions().get(Path::new("/net")), Some(&true));
        assert_eq!(b.decisions().get(Path::new("/local")), Some(&false));
        assert_eq!(b.decisions().get(Path::new("/new")), None);
        b.sync(&dirs(&["/local"]), &polling_only);
        assert_eq!(b.decisions().len(), 1);
    }

    #[test]
    fn directories_polled_by_choice_are_never_dropped_as_missing() {
        let mut b = backend(true);
        b.sync(&dirs(&["/net", "/local"]), &|d| d == Path::new("/net"));
        b.drop_matching(&|_| true);
        assert!(b.dirs.contains(Path::new("/net")));
        assert!(!b.dirs.contains(Path::new("/local")));
    }

    #[test]
    fn dropping_nothing_changes_nothing() {
        let mut b = backend(true);
        b.sync(&dirs(&["/a"]), &never);
        b.drop_matching(&never);
        assert_eq!(watching(&b), &dirs(&["/a"]));
        assert!(!b.needs_fast_poll());
    }
}
