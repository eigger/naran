import type { Text } from "@codemirror/state";
import type { Chunk } from "@codemirror/merge";
import { diffLinesWith, lineKey, type DiffOptions } from "./diffOptions";

export type LineRange = [from: number, to: number, kind: "present" | "modified"];
export type MissingRange = [before: number, count: number];
export interface SplitRows {
  lines: LineRange[];
  missing: MissingRange[];
}

// Half-open line ranges on both sides. A zero-length side is the insertion point for the other.
export type AlignedLines = [fromA: number, toA: number, fromB: number, toB: number];

export function lineIndex(doc: Text, pos: number): number {
  return pos > doc.length ? doc.lines : doc.lineAt(pos).number - 1;
}

// CodeMirror chunks can include context or coalesce nearby line hunks. Recover line ranges
// from their local windows after an edit, when the initial Rust hunks no longer apply.
export function liveLineHunks(a: Text, b: Text, chunks: readonly Chunk[], options: DiffOptions): number[] {
  const windows: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
  for (const c of chunks) {
    const fromA = Math.max(0, lineIndex(a, c.fromA) - 1);
    const fromB = Math.max(0, lineIndex(b, c.fromB) - 1);
    const toA = Math.min(a.lines, lineIndex(a, c.toA) + 1);
    const toB = Math.min(b.lines, lineIndex(b, c.toB) + 1);
    const prev = windows.at(-1);
    if (prev && (prev.toA >= fromA || prev.toB >= fromB)) {
      prev.toA = toA;
      prev.toB = toB;
    } else {
      windows.push({ fromA, toA, fromB, toB });
    }
  }
  const slice = (doc: Text, from: number, to: number) =>
    doc.sliceString(doc.line(from + 1).from, doc.line(to).to);
  const out: number[] = [];
  for (const { fromA, toA, fromB, toB } of windows) {
    const hunks = diffLinesWith(slice(a, fromA, toA), slice(b, fromB, toB), options);
    for (let i = 0; i < hunks.length; i += 4) {
      out.push(hunks[i] + fromA, hunks[i + 1] + fromA, hunks[i + 2] + fromB, hunks[i + 3] + fromB);
    }
  }
  return out;
}

const property = /^\s*["']?([\p{L}\p{N}_.-]+)["']?\s*[:=]/u;
const words = (line: string) => line.match(/[\p{L}\p{N}_]+/gu) ?? [];

function related(a: string, b: string): boolean {
  const keyA = property.exec(a)?.[1];
  const keyB = property.exec(b)?.[1];
  if (keyA && keyB) return keyA === keyB;
  const as = new Set(words(a.slice(0, 512))), bs = new Set(words(b.slice(0, 512)));
  let common = 0;
  for (const word of as) if (bs.has(word)) common++;
  return common > 0 && (common === as.size && common === bs.size || common >= 2 && common * 2 >= Math.max(as.size, bs.size));
}

export function splitRows(a: Text, b: Text, hunks: ArrayLike<number>, options: DiffOptions) {
  const left: SplitRows = { lines: [], missing: [] };
  const right: SplitRows = { lines: [], missing: [] };
  const aligned: AlignedLines[] = [];
  const record = (fromA: number, toA: number, fromB: number, toB: number) => {
    const prev = aligned.at(-1);
    const countA = toA - fromA;
    const countB = toB - fromB;
    if (prev && prev[1] === fromA && prev[3] === fromB &&
        (prev[1] > prev[0]) === (countA > 0) && (prev[3] > prev[2]) === (countB > 0)) {
      prev[1] = toA;
      prev[3] = toB;
    } else {
      aligned.push([fromA, toA, fromB, toB]);
    }
  };
  const add = (side: SplitRows, from: number, to: number, kind: LineRange[2]) => {
    if (from >= to) return;
    const last = side.lines.at(-1);
    if (last?.[1] === from && last[2] === kind) last[1] = to;
    else side.lines.push([from, to, kind]);
  };
  const key = (doc: Text, row: number) => lineKey(doc.line(row + 1).text.trim(), options);
  for (let i = 0; i < hunks.length; i += 4) {
    let [ai, ae, bi, be] = [hunks[i], hunks[i + 1], hunks[i + 2], hunks[i + 3]];
    // CodeMirror represents an empty document as one editable line.
    if (a.length === 0 && b.length > 0) ai = ae = 0;
    if (b.length === 0 && a.length > 0) bi = be = 0;
    while (ai < ae && bi < be) {
      const x = key(a, ai), y = key(b, bi);
      if (related(x, y)) {
        record(ai, ai + 1, bi, bi + 1);
        add(left, ai, ++ai, "modified");
        add(right, bi, ++bi, "modified");
        continue;
      }
      // Find a nearby counterpart before deciding which side gained or lost a row.
      let skipA = 0, skipB = 0;
      for (let n = 1; n <= 8; n++) {
        if (ai + n < ae && related(key(a, ai + n), y)) { skipA = n; break; }
        if (bi + n < be && related(x, key(b, bi + n))) { skipB = n; break; }
      }
      if (skipA) {
        record(ai, ai + skipA, bi, bi);
        add(left, ai, ai + skipA, "present");
        right.missing.push([bi, skipA]);
        ai += skipA;
      } else if (skipB) {
        record(ai, ai, bi, bi + skipB);
        add(right, bi, bi + skipB, "present");
        left.missing.push([ai, skipB]);
        bi += skipB;
      } else {
        record(ai, ai + 1, bi, bi + 1);
        add(left, ai, ++ai, "present");
        add(right, bi, ++bi, "present");
      }
    }
    if (ai < ae) {
      record(ai, ae, bi, bi);
      add(left, ai, ae, "present");
      right.missing.push([bi, ae - ai]);
    }
    if (bi < be) {
      record(ai, ai, bi, be);
      add(right, bi, be, "present");
      left.missing.push([ai, be - bi]);
    }
  }
  return { left, right, aligned };
}
