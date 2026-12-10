//! Persists and restores the main window bounds (`window-state.json` next to `settings.json`).
//!
//! Normal bounds (`outer_position` + `inner_size`) are restored while the window is hidden, and
//! any saved maximized state is applied inside `reveal_window()` right after `show()` so Windows
//! does not flash unstyled content prematurely.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use naran_core::Error;
use serde::{Deserialize, Serialize};

use crate::settings::{data_dir, lock_beside};

const STATE_FILE: &str = "window-state.json";
const LOCK_FILE: &str = "window-state.lock";
const DEBOUNCE_DELAY: Duration = Duration::from_millis(400);
const CASCADE_OFFSET: i32 = 28;
const MIN_SIZE: u32 = 200;
const MAX_SIZE: u32 = 32_768;
const MAX_COORD: i32 = 100_000;
const MIN_VISIBLE_X: i64 = 120;
const MIN_VISIBLE_Y: i64 = 48;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

impl WindowState {
    pub fn is_valid(&self) -> bool {
        (MIN_SIZE..=MAX_SIZE).contains(&self.width)
            && (MIN_SIZE..=MAX_SIZE).contains(&self.height)
            && (-MAX_COORD..=MAX_COORD).contains(&self.x)
            && (-MAX_COORD..=MAX_COORD).contains(&self.y)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowSnapshot {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub minimized: bool,
    pub maximized: bool,
}

/// Pure state transition for `Moved`/`Resized`/`CloseRequested` snapshots.
pub fn update_state(prev: Option<WindowState>, snap: WindowSnapshot) -> Option<WindowState> {
    if snap.minimized {
        return prev;
    }
    if snap.maximized {
        if let Some(p) = prev {
            return Some(WindowState {
                maximized: true,
                ..p
            });
        }
    }
    let candidate = WindowState {
        x: snap.x,
        y: snap.y,
        width: snap.width,
        height: snap.height,
        maximized: snap.maximized,
    };
    if candidate.is_valid() {
        Some(candidate)
    } else {
        prev
    }
}

/// Clamps `saved` into the best-matching monitor work area, or centers it on the primary monitor
/// when no connected monitor overlaps enough to keep the title bar reachable.
pub fn clamp_to_monitors(
    saved: WindowState,
    monitors: &[MonitorRect],
    primary_idx: usize,
) -> Option<WindowState> {
    if !saved.is_valid() || monitors.is_empty() {
        return None;
    }
    let saved_l = saved.x as i64;
    let saved_t = saved.y as i64;
    let saved_r = saved_l + saved.width as i64;
    let saved_b = saved_t + saved.height as i64;
    let req_ox = (saved.width as i64).min(MIN_VISIBLE_X);
    let req_oy = (saved.height as i64).min(MIN_VISIBLE_Y);

    let best = monitors
        .iter()
        .filter(|m| m.width > 0 && m.height > 0)
        .filter_map(|m| {
            let ml = m.x as i64;
            let mt = m.y as i64;
            let mr = ml + m.width as i64;
            let mb = mt + m.height as i64;
            let ox = (saved_r.min(mr) - saved_l.max(ml)).max(0);
            let oy = (saved_b.min(mb) - saved_t.max(mt)).max(0);
            if ox >= req_ox && oy >= req_oy {
                Some((ox * oy, m))
            } else {
                None
            }
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, m)| m);

    if let Some(m) = best {
        let width = saved.width.min(m.width).max(1);
        let height = saved.height.min(m.height).max(1);
        let min_x = (width as i64).min(MIN_VISIBLE_X);
        let min_y = (height as i64).min(MIN_VISIBLE_Y);
        let ml = m.x as i64;
        let mt = m.y as i64;
        let mr = ml + m.width as i64;
        let mb = mt + m.height as i64;
        let y = saved_t.clamp(mt, mb - min_y) as i32;
        let mut x = saved_l.clamp(ml - (width as i64 - min_x), mr - min_x) as i32;
        if width == m.width && ((x as i64) < ml - 16 || (x as i64) > ml + 16) {
            x = m.x;
        }
        return Some(WindowState {
            x,
            y,
            width,
            height,
            maximized: saved.maximized,
        });
    }

    let primary = monitors
        .get(primary_idx.min(monitors.len() - 1))
        .filter(|m| m.width > 0 && m.height > 0)
        .or_else(|| monitors.iter().find(|m| m.width > 0 && m.height > 0))?;
    let width = saved.width.min(primary.width).max(1);
    let height = saved.height.min(primary.height).max(1);
    let x = (primary.x as i64 + (primary.width as i64 - width as i64) / 2) as i32;
    let y = (primary.y as i64 + (primary.height as i64 - height as i64) / 2) as i32;
    Some(WindowState {
        x,
        y,
        width,
        height,
        maximized: saved.maximized,
    })
}

/// Computes bounds for a secondary `--folder-window`, slightly offset without starting maximized.
pub fn cascade_for_secondary(
    base: WindowState,
    monitors: &[MonitorRect],
    primary_idx: usize,
) -> Option<WindowState> {
    let shifted = WindowState {
        x: base.x.saturating_add(CASCADE_OFFSET),
        y: base.y.saturating_add(CASCADE_OFFSET),
        maximized: false,
        ..base
    };
    clamp_to_monitors(shifted, monitors, primary_idx)
}

fn state_path() -> PathBuf {
    data_dir().join(STATE_FILE)
}

fn load_from(path: &Path) -> Option<WindowState> {
    let text = std::fs::read_to_string(path).ok()?;
    let state: WindowState = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    state.is_valid().then_some(state)
}

fn save_to(path: &Path, state: WindowState) -> Result<(), Error> {
    let _lock = lock_beside(path, LOCK_FILE)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|source| Error::Io {
            path: dir.to_path_buf(),
            source,
        })?;
    }
    let json = serde_json::to_vec_pretty(&state).expect("window state serialize");
    naran_core::io::write_atomic(path, &json)
}

#[derive(Default)]
struct TrackerInner {
    current: Option<WindowState>,
    last_saved: Option<WindowState>,
    pending_maximize: bool,
    save_at: Option<Instant>,
    worker_running: bool,
}

pub struct WindowStateTracker {
    path: PathBuf,
    persist: bool,
    initial: Option<WindowState>,
    inner: Arc<Mutex<TrackerInner>>,
    io_lock: Arc<Mutex<()>>,
}

impl WindowStateTracker {
    pub fn new(persist: bool) -> Self {
        let path = state_path();
        let initial = load_from(&path);
        Self {
            path,
            persist,
            initial,
            inner: Arc::new(Mutex::new(TrackerInner::default())),
            io_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn restore_before_show(&self, window: &tauri::WebviewWindow, secondary: bool) {
        let Some(saved) = self.initial else {
            return;
        };
        let (monitors, primary_idx) = collect_monitors(window);
        let restored = if secondary {
            cascade_for_secondary(saved, &monitors, primary_idx)
        } else {
            clamp_to_monitors(saved, &monitors, primary_idx)
        };
        let Some(r) = restored else {
            return;
        };
        let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            r.x, r.y,
        )));
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
            r.width, r.height,
        )));
        let mut g = self.inner.lock().unwrap();
        g.pending_maximize = !secondary && r.maximized;
        g.current = Some(r);
        if !secondary && r == saved {
            g.last_saved = Some(r);
        }
    }

    pub fn apply_post_show(&self, window: &tauri::WebviewWindow) {
        let maximize = {
            let mut g = self.inner.lock().unwrap();
            std::mem::take(&mut g.pending_maximize)
        };
        if maximize {
            let _ = window.maximize();
        }
    }

    pub fn on_window_event(&self, window: &tauri::Window, event: &tauri::WindowEvent, ready: bool) {
        if !self.persist || window.label() != "main" {
            return;
        }
        match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                if ready {
                    self.record(window, true);
                }
            }
            tauri::WindowEvent::CloseRequested { .. } => {
                if ready {
                    self.record(window, false);
                }
                self.flush();
            }
            tauri::WindowEvent::Destroyed => {
                self.flush();
            }
            _ => {}
        }
    }

    fn record(&self, window: &tauri::Window, schedule_write: bool) {
        let Ok(minimized) = window.is_minimized() else {
            return;
        };
        let Ok(maximized) = window.is_maximized() else {
            return;
        };
        let Ok(pos) = window.outer_position() else {
            return;
        };
        let Ok(size) = window.inner_size() else {
            return;
        };
        let snap = WindowSnapshot {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            minimized,
            maximized,
        };
        let mut g = self.inner.lock().unwrap();
        let next = update_state(g.current, snap);
        if next != g.current {
            g.current = next;
        }
        if schedule_write && g.current != g.last_saved && g.current.is_some() {
            g.save_at = Some(Instant::now() + DEBOUNCE_DELAY);
            if !g.worker_running {
                g.worker_running = true;
                let inner = Arc::clone(&self.inner);
                let io_lock = Arc::clone(&self.io_lock);
                let path = self.path.clone();
                std::thread::spawn(move || debounce_worker(inner, io_lock, path));
            }
        }
    }

    fn flush(&self) {
        if !self.persist {
            return;
        }
        flush_now(&self.inner, &self.io_lock, &self.path);
    }
}

fn debounce_worker(inner: Arc<Mutex<TrackerInner>>, io_lock: Arc<Mutex<()>>, path: PathBuf) {
    loop {
        let wait = {
            let mut g = inner.lock().unwrap();
            match g.save_at {
                None => {
                    g.worker_running = false;
                    return;
                }
                Some(deadline) => {
                    let now = Instant::now();
                    if now < deadline {
                        deadline - now
                    } else {
                        g.save_at = None;
                        Duration::ZERO
                    }
                }
            }
        };
        if !wait.is_zero() {
            std::thread::sleep(wait);
            continue;
        }
        flush_now(&inner, &io_lock, &path);
    }
}

fn flush_now(inner: &Mutex<TrackerInner>, io_lock: &Mutex<()>, path: &Path) {
    let _io = io_lock.lock().unwrap();
    let candidate = {
        let mut g = inner.lock().unwrap();
        g.save_at = None;
        if g.current != g.last_saved {
            g.current
        } else {
            None
        }
    };
    if let Some(state) = candidate {
        if save_to(path, state).is_ok() {
            let mut g = inner.lock().unwrap();
            g.last_saved = Some(state);
        }
    }
}

fn collect_monitors(window: &tauri::WebviewWindow) -> (Vec<MonitorRect>, usize) {
    let available = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let primary_rect = primary.as_ref().map(monitor_to_rect);

    let mut rects = Vec::with_capacity(available.len());
    let mut primary_idx = 0;
    for m in &available {
        let rect = monitor_to_rect(m);
        if rect.width == 0 || rect.height == 0 {
            continue;
        }
        if primary_rect == Some(rect) {
            primary_idx = rects.len();
        }
        rects.push(rect);
    }
    if rects.is_empty() {
        if let Some(rect) = primary_rect.filter(|r| r.width > 0 && r.height > 0) {
            rects.push(rect);
        }
    }
    (rects, primary_idx)
}

fn monitor_to_rect(m: &tauri::Monitor) -> MonitorRect {
    let area = m.work_area();
    MonitorRect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn single_monitor() -> Vec<MonitorRect> {
        vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1032,
        }]
    }

    #[test]
    fn save_and_load_round_trips_and_rejects_corrupt_or_out_of_range() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE);
        assert_eq!(load_from(&path), None);

        let saved = WindowState {
            x: 120,
            y: 80,
            width: 1400,
            height: 900,
            maximized: true,
        };
        save_to(&path, saved).unwrap();
        assert_eq!(load_from(&path), Some(saved));

        // UTF-8 BOM is tolerated.
        let raw = std::fs::read(&path).unwrap();
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice(&raw);
        std::fs::write(&path, with_bom).unwrap();
        assert_eq!(load_from(&path), Some(saved));

        // Out-of-range size (e.g. tiny or Windows minimized -32000) is ignored.
        std::fs::write(
            &path,
            r#"{"x":-32000,"y":-32000,"width":160,"height":28,"maximized":false}"#,
        )
        .unwrap();
        assert_eq!(load_from(&path), None);

        // Invalid JSON falls back to None without panic.
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(load_from(&path), None);
    }

    #[test]
    fn clamp_keeps_valid_and_snap_positions_on_matching_monitor() {
        let monitors = single_monitor();
        let normal = WindowState {
            x: 200,
            y: 100,
            width: 1200,
            height: 800,
            maximized: false,
        };
        assert_eq!(clamp_to_monitors(normal, &monitors, 0), Some(normal));

        // Windows 11 left half-snap has a subtle invisible border at x = -7.
        let snapped = WindowState {
            x: -7,
            y: 0,
            width: 960,
            height: 1032,
            maximized: false,
        };
        assert_eq!(clamp_to_monitors(snapped, &monitors, 0), Some(snapped));

        // Left-edge snapped full-width window aligns cleanly when needed.
        let full_offset = WindowState {
            x: -40,
            y: 0,
            width: 1920,
            height: 1032,
            maximized: false,
        };
        assert_eq!(clamp_to_monitors(full_offset, &monitors, 0).unwrap().x, 0);
    }

    #[test]
    fn clamp_supports_negative_secondary_monitors_and_nudge_above_top() {
        let monitors = vec![
            MonitorRect {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1040,
            },
            MonitorRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
        ];
        let on_left_monitor = WindowState {
            x: -1700,
            y: 120,
            width: 1400,
            height: 880,
            maximized: true,
        };
        assert_eq!(
            clamp_to_monitors(on_left_monitor, &monitors, 1),
            Some(on_left_monitor)
        );

        // Title bar nudged above top of left monitor clamps y down to monitor top.
        let above_top = WindowState {
            x: -1700,
            y: -120,
            width: 1400,
            height: 880,
            maximized: false,
        };
        assert_eq!(clamp_to_monitors(above_top, &monitors, 1).unwrap().y, 0);
    }

    #[test]
    fn clamp_centers_on_primary_when_saved_monitor_is_disconnected_and_shrinks_oversized() {
        let monitors = vec![
            MonitorRect {
                x: 1920,
                y: 0,
                width: 1280,
                height: 720,
            },
            MonitorRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
        ];
        // Saved on a disconnected monitor far to the right, oversized for 1080p.
        let lost_oversized = WindowState {
            x: 4200,
            y: 100,
            width: 2400,
            height: 1400,
            maximized: true,
        };
        assert_eq!(
            clamp_to_monitors(lost_oversized, &monitors, 1),
            Some(WindowState {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
                maximized: true,
            })
        );

        // Saved normal-sized window on a disconnected monitor is centered on the primary monitor.
        let lost_normal = WindowState {
            x: 4200,
            y: 100,
            width: 1440,
            height: 800,
            maximized: false,
        };
        assert_eq!(
            clamp_to_monitors(lost_normal, &monitors, 1),
            Some(WindowState {
                x: 240,
                y: 116,
                width: 1440,
                height: 800,
                maximized: false,
            })
        );
    }

    #[test]
    fn cascade_for_secondary_offsets_position_and_clears_maximized() {
        let monitors = single_monitor();
        let base = WindowState {
            x: 100,
            y: 80,
            width: 1400,
            height: 900,
            maximized: true,
        };
        let cascaded = cascade_for_secondary(base, &monitors, 0).unwrap();
        assert_eq!(
            cascaded,
            WindowState {
                x: 128,
                y: 108,
                width: 1400,
                height: 900,
                maximized: false,
            }
        );
    }

    #[test]
    fn update_state_preserves_normal_bounds_when_maximized_or_minimized() {
        let normal = update_state(
            None,
            WindowSnapshot {
                x: 120,
                y: 90,
                width: 1280,
                height: 820,
                minimized: false,
                maximized: false,
            },
        )
        .unwrap();

        // Maximizing updates only the maximized flag, keeping normal bounds intact.
        let max_state = update_state(
            Some(normal),
            WindowSnapshot {
                x: -8,
                y: -8,
                width: 1920,
                height: 1040,
                minimized: false,
                maximized: true,
            },
        )
        .unwrap();
        assert_eq!(
            max_state,
            WindowState {
                x: 120,
                y: 90,
                width: 1280,
                height: 820,
                maximized: true,
            }
        );

        // Minimizing (-32000, -32000) does not overwrite normal or maximized state.
        let min_state = update_state(
            Some(max_state),
            WindowSnapshot {
                x: -32000,
                y: -32000,
                width: 160,
                height: 28,
                minimized: true,
                maximized: false,
            },
        );
        assert_eq!(min_state, Some(max_state));
    }
}
