// Spike 2 phase B: the Rust side "reads" two files (generated here), computes a
// line-level diff with imara-diff (Histogram), and hands text + hunks to the UI.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::ops::Range;
use std::sync::OnceLock;
use std::time::Instant;

use imara_diff::intern::InternedInput;
use imara_diff::{diff, Algorithm};
use serde::Serialize;

static START: OnceLock<Instant> = OnceLock::new();

fn log(msg: &str) {
    use std::io::Write;
    let path = std::env::current_exe().unwrap().with_file_name("spike2-log.txt");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let t = START.get().map(|s| s.elapsed().as_secs_f64() * 1000.0).unwrap_or(-1.0);
        let _ = writeln!(f, "{t:9.1} ms  {msg}");
    }
}

// --- Same generator as src/main.ts (mulberry32, seed 42) ---------------------

struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let s = self.0;
        let mut t = (s ^ (s >> 15)).wrapping_mul(1 | s);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() * n as f64).floor() as usize
    }
}

const WORDS: [&str; 12] = ["value", "result", "config", "items", "index", "buffer", "name", "path", "count", "state", "offset", "handler"];

fn make_line(r: &mut Rng, i: usize) -> String {
    let indent = "    ".repeat(r.below(4));
    let kind = r.below(6);
    let mut w = || WORDS[r.below(WORDS.len())];
    match kind {
        0 => { let a = w(); let b = w(); format!("{indent}const {a}_{i} = compute({b}, {});", r.below(1000)) }
        1 => { let a = w(); format!("{indent}if ({a}.length > {}) {{", r.below(100)) }
        2 => format!("{indent}}}"),
        3 => { let (a, b, c) = (w(), w(), w()); format!("{indent}// {a} {b} {c} 처리 {i}") }
        4 => { let (a, b, c) = (w(), w(), w()); format!("{indent}{a}.push({{ id: {i}, {b}: \"{c}-{}\" }});", r.below(99999)) }
        _ => { let (a, b) = (w(), w()); format!("{indent}return {a} + {b} * {};", r.below(10)) }
    }
}

fn bump_first_number(s: &str) -> String {
    let bytes = s.as_bytes();
    if let Some(start) = bytes.iter().position(|b| b.is_ascii_digit()) {
        let end = start + bytes[start..].iter().take_while(|b| b.is_ascii_digit()).count();
        let n: u64 = s[start..end].parse().unwrap_or(0);
        format!("{}{}{}", &s[..start], n + 1, &s[end..])
    } else {
        s.to_string()
    }
}

#[derive(Serialize)]
struct Pair {
    a: String,
    b: String,
    edits: usize,
    /// Flat [a_start, a_end, b_start, b_end, ...] in line numbers (0-based, end exclusive).
    hunks: Vec<u32>,
    gen_ms: f64,
    rust_diff_ms: f64,
}

#[tauri::command]
fn make_pair(lines: usize, ratio: f64) -> Pair {
    log(&format!("make_pair {lines} {ratio}"));
    let t0 = Instant::now();
    let mut r = Rng(42);
    let left: Vec<String> = (0..lines).map(|i| make_line(&mut r, i)).collect();
    let mut right: Vec<String> = Vec::with_capacity(lines + lines / 50);
    let mut edits = 0;
    for (i, l) in left.iter().enumerate() {
        let x = r.next();
        if x < ratio / 3.0 { edits += 1; continue; }
        if x < 2.0 * ratio / 3.0 { edits += 1; right.push(bump_first_number(l)); continue; }
        if x < ratio { edits += 1; right.push(l.clone()); right.push(make_line(&mut r, lines + i)); continue; }
        right.push(l.clone());
    }
    let a = left.join("\n");
    let b = right.join("\n");
    let gen_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let t1 = Instant::now();
    let input = InternedInput::new(a.as_str(), b.as_str());
    let mut hunks = Vec::new();
    diff(Algorithm::Histogram, &input, |before: Range<u32>, after: Range<u32>| {
        hunks.extend_from_slice(&[before.start, before.end, after.start, after.end]);
    });
    let rust_diff_ms = t1.elapsed().as_secs_f64() * 1000.0;

    Pair { a, b, edits, hunks, gen_ms, rust_diff_ms }
}

/// Milliseconds since the process started (to measure time to an interactive page).
#[tauri::command]
fn uptime_ms() -> f64 {
    log("uptime_ms");
    START.get().map(|s| s.elapsed().as_secs_f64() * 1000.0).unwrap_or(-1.0)
}

/// Writes the results next to the exe; exits when `done` is true.
#[tauri::command]
fn report(app: tauri::AppHandle, json: String, done: bool) {
    log(&format!("report done={done} len={}", json.len()));
    let path = std::env::current_exe().unwrap().with_file_name("spike2-results.json");
    let _ = std::fs::write(&path, json);
    if done {
        app.exit(0);
    }
}

fn main() {
    START.get_or_init(Instant::now);
    log("main start");
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![make_pair, uptime_ms, report])
        .on_page_load(|_w, p| log(&format!("page load {:?} {}", p.event(), p.url())))
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
