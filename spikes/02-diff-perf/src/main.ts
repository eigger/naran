// Spike 2: how fast is CodeMirror's MergeView on large files inside a Chromium WebView?
// Results are shown on the page and kept in window.__results for automation.

import { MergeView, diff, Change } from "@codemirror/merge";
import { EditorView, lineNumbers, highlightActiveLineGutter } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { loadPair, tauri } from "./source";

type Result = Record<string, string | number | boolean>;
declare global {
  interface Window {
    __results: Result[];
    __running: boolean;
    __runCase: (lines: number, ratio: number, collapse: boolean, mode?: Mode) => Promise<Result>;
  }
}
window.__results = [];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const host = $("host");
const statusEl = $("status");
const resultsEl = $("results");

let view: MergeView | null = null;

const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
const ms = (n: number) => Math.round(n * 10) / 10;
const heapMB = () => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return m ? Math.round(m.usedJSHeapSize / 1048576) : -1;
};

// --- Test data ---------------------------------------------------------------

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["value", "result", "config", "items", "index", "buffer", "name", "path", "count", "state", "offset", "handler"];

function makeLine(rnd: () => number, i: number): string {
  const indent = "    ".repeat(Math.floor(rnd() * 4));
  const w = () => WORDS[Math.floor(rnd() * WORDS.length)];
  switch (Math.floor(rnd() * 6)) {
    case 0: return `${indent}const ${w()}_${i} = compute(${w()}, ${Math.floor(rnd() * 1000)});`;
    case 1: return `${indent}if (${w()}.length > ${Math.floor(rnd() * 100)}) {`;
    case 2: return `${indent}}`;
    case 3: return `${indent}// ${w()} ${w()} ${w()} 처리 ${i}`;
    case 4: return `${indent}${w()}.push({ id: ${i}, ${w()}: "${w()}-${Math.floor(rnd() * 99999)}" });`;
    default: return `${indent}return ${w()} + ${w()} * ${Math.floor(rnd() * 10)};`;
  }
}

export function makePair(lines: number, ratio: number): { a: string; b: string; edits: number } {
  const rnd = mulberry32(42);
  const left: string[] = [];
  for (let i = 0; i < lines; i++) left.push(makeLine(rnd, i));
  const right: string[] = [];
  let edits = 0;
  for (let i = 0; i < left.length; i++) {
    const r = rnd();
    if (r < ratio / 3) { edits++; continue; }                                  // delete
    if (r < (2 * ratio) / 3) { edits++; right.push(left[i].replace(/\d+/, (d) => String(+d + 1))); continue; } // modify
    if (r < ratio) { edits++; right.push(left[i]); right.push(makeLine(rnd, lines + i)); continue; }          // insert
    right.push(left[i]);
  }
  return { a: left.join("\n"), b: right.join("\n"), edits };
}

// --- Measurements ------------------------------------------------------------

async function measureScroll(scroller: HTMLElement, durationMs = 3000) {
  const total = scroller.scrollHeight - scroller.clientHeight;
  const frames: number[] = [];
  const start = performance.now();
  let last = start;
  scroller.scrollTop = 0;
  await nextFrame();
  for (;;) {
    const now = await nextFrame();
    frames.push(now - last);
    last = now;
    const t = (now - start) / durationMs;
    if (t >= 1) break;
    scroller.scrollTop = total * t;
  }
  frames.sort((x, y) => x - y);
  const avg = frames.reduce((s, f) => s + f, 0) / frames.length;
  return {
    scroll_frames: frames.length,
    scroll_fps: Math.round(1000 / avg),
    scroll_p95_ms: ms(frames[Math.floor(frames.length * 0.95)]),
    scroll_max_ms: ms(frames[frames.length - 1]),
    scroll_long_frames: frames.filter((f) => f > 50).length,
  };
}

// mode "default": MergeView default (scanLimit 500 -> falls back to coarse chunks on big diffs)
// mode "precise": CodeMirror's char-level diff with no scan limit (5 s safety timeout)
// mode "rust"   : line hunks from Rust (imara-diff Histogram), word-level refinement per hunk in JS
type Mode = "default" | "precise" | "rust";

function lineStarts(s: string): number[] {
  const starts = [0];
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function changesFromHunks(a: string, b: string, hunks: number[]): Change[] {
  const sa = lineStarts(a), sb = lineStarts(b);
  const offA = (l: number) => (l < sa.length ? sa[l] : a.length);
  const offB = (l: number) => (l < sb.length ? sb[l] : b.length);
  const out: Change[] = [];
  for (let i = 0; i < hunks.length; i += 4) {
    const fA = offA(hunks[i]), tA = offA(hunks[i + 1]), fB = offB(hunks[i + 2]), tB = offB(hunks[i + 3]);
    if (fA === tA || fB === tB) { out.push(new Change(fA, tA, fB, tB)); continue; }
    for (const c of diff(a.slice(fA, tA), b.slice(fB, tB)))
      out.push(new Change(c.fromA + fA, c.toA + fA, c.fromB + fB, c.toB + fB));
  }
  return out;
}

async function runCase(lines: number, ratio: number, collapse: boolean, mode: Mode = "precise"): Promise<Result> {
  const precise = mode !== "default";
  window.__running = true;
  statusEl.textContent = `측정 중: ${lines.toLocaleString()}줄, ${ratio * 100}%, 접기 ${collapse ? "켬" : "끔"}, 모드 ${mode}…`;
  view?.destroy(); view = null; host.replaceChildren();
  await nextFrame();

  const heap0 = heapMB();
  const t0 = performance.now();
  const { a, b, edits, source, hunks, gen_ms, rust_diff_ms } = await loadPair(lines, ratio, makePair);
  if (mode === "rust" && !hunks) throw new Error("rust mode needs Tauri");
  const tLoad = performance.now() - t0;

  const t1 = performance.now();
  const regionConfig = { scanLimit: 1e9, timeout: 2000 };
  let changes: readonly Change[];
  let diffConfig: { scanLimit?: number; timeout?: number; override?: (x: string, y: string) => readonly Change[] };
  if (mode === "rust") {
    const pre = changesFromHunks(a, b, hunks!);
    changes = pre;
    // Initial build uses the precomputed result; later edits re-diff only small regions.
    diffConfig = { override: (x, y) => (x.length === a.length && y.length === b.length && x === a && y === b) ? pre : diff(x, y, regionConfig) };
  } else {
    diffConfig = precise ? { scanLimit: 1e9, timeout: 5000 } : { scanLimit: 500 };
    changes = diff(a, b, diffConfig);
  }
  const tDiff = performance.now() - t1;

  const ext = [lineNumbers(), highlightActiveLineGutter(), EditorView.editable.of(true)];
  const t2 = performance.now();
  view = new MergeView({
    a: { doc: a, extensions: ext },
    b: { doc: b, extensions: ext },
    parent: host,
    highlightChanges: true,
    diffConfig,
    gutter: true,
    ...(collapse ? { collapseUnchanged: { margin: 3, minSize: 8 } } : {}),
  });
  const tConstruct = performance.now() - t2;
  const chunksInitial = view.chunks.length;
  const biggestChunkLines = Math.max(0, ...view.chunks.map((c) =>
    view!.b.state.doc.lineAt(Math.min(c.toB, view!.b.state.doc.length)).number - view!.b.state.doc.lineAt(c.fromB).number + 1));
  await nextFrame(); await nextFrame();
  const tFirstPaint = performance.now() - t2;

  const scroll = await measureScroll(view.dom);

  // One edit in the right pane near the middle; MergeView re-diffs on change.
  const bView = view.b;
  const mid = bView.state.doc.line(Math.floor(bView.state.doc.lines / 2));
  const t3 = performance.now();
  bView.dispatch({ changes: { from: mid.from, insert: "edited " } });
  const tEditSync = performance.now() - t3;
  await nextFrame();
  const tEditPaint = performance.now() - t3;

  const result: Result = {
    lines, ratio, collapse, mode, source,
    gen_ms: gen_ms ?? -1, rust_diff_ms: rust_diff_ms ?? -1,
    size_kb: Math.round((a.length + b.length) / 1024),
    edits_made: edits,
    diff_changes: changes.length,
    chunks: chunksInitial,
    chunks_after_edit: view.chunks.length,
    biggest_chunk_lines: biggestChunkLines,
    load_ms: ms(tLoad),
    diff_ms: ms(tDiff),
    construct_ms: ms(tConstruct),
    first_paint_ms: ms(tFirstPaint),
    ...scroll,
    edit_sync_ms: ms(tEditSync),
    edit_paint_ms: ms(tEditPaint),
    heap_mb: heapMB(),
    heap_delta_mb: heap0 >= 0 ? heapMB() - heap0 : -1,
  };
  window.__results.push(result);
  render();
  statusEl.textContent = "완료";
  window.__running = false;
  return result;
}
window.__runCase = runCase;

function render() {
  const keys = ["lines", "ratio", "collapse", "mode", "source", "rust_diff_ms", "size_kb", "diff_changes", "chunks", "chunks_after_edit", "biggest_chunk_lines", "load_ms", "diff_ms", "construct_ms", "first_paint_ms",
    "scroll_fps", "scroll_p95_ms", "scroll_max_ms", "scroll_long_frames", "edit_paint_ms", "heap_mb"];
  const rows = window.__results.map((r) => keys.map((k) => String(r[k])));
  const widths = keys.map((k, i) => Math.max(k.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padStart(widths[i])).join("  ");
  resultsEl.textContent = [line(keys), ...rows.map(line)].join("\n");
}

$("run").addEventListener("click", () => {
  void runCase(+$<HTMLSelectElement>("lines").value, +$<HTMLSelectElement>("ratio").value, $<HTMLInputElement>("collapse").checked);
});
$("runAll").addEventListener("click", async () => {
  for (const lines of [10000, 100000, 300000])
    for (const collapse of [true, false]) await runCase(lines, 0.01, collapse, tauri ? "rust" : "precise");
});

// Avoid an unused-import error when tree-shaking EditorState in some builds.
void EditorState;

// Inside Tauri: run the whole suite automatically, write results via Rust, exit.
const tauriApi = tauri;
if (tauriApi) {
  const tauri = tauriApi;
  void (async () => {
    const pageReadyMs = await tauri.invoke<number>("uptime_ms");
    const cases: [number, boolean, Mode][] = [
      [10000, true, "rust"], [100000, true, "rust"], [100000, false, "rust"],
      [300000, true, "rust"], [100000, true, "precise"],
    ];
    const save = (done: boolean, current = "") => tauri.invoke("report", {
      json: JSON.stringify({ page_ready_ms: pageReadyMs, visibility: document.visibilityState, current, results: window.__results }, null, 2), done });
    for (const [lines, collapse, mode] of cases) {
      await save(false, `${lines}/${collapse}/${mode}`);
      try { await runCase(lines, 0.01, collapse, mode); }
      catch (e) { window.__results.push({ lines, collapse, mode, error: String(e) }); }
    }
    await save(true);
  })();
}
