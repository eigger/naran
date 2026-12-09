// Maps line hunks to CodeMirror `Change`s for `MergeView`'s `diffConfig.override`.
//
// Never rely on MergeView's default diff (scanLimit 500): on big files it silently collapses the
// whole document into one change (Spike 2). The initial line ranges come from Rust (imara-diff).
// Edits make CodeMirror re-diff the affected region (a whole changed block can be thousands of
// lines); that re-diff runs a fast JS line diff (`lineDiff.ts`) and only then refines small
// changed ranges to word level, so typing in a huge block never goes through CodeMirror's
// quadratic char diff. Word level highlighting is computed only inside changed ranges.

import { Change, presentableDiff, type DiffConfig } from "@codemirror/merge";
import { diffLinesWith, foldCase, hasDiffOptions, isIgnoredChange, NO_DIFF_OPTIONS, type DiffOptions } from "./diffOptions";

/** Word-level diff limits per changed range. */
const WORD_DIFF: DiffConfig = { scanLimit: 20000, timeout: 30 };
/** Changed ranges bigger than this (chars, both sides together) are shown as plain line changes. */
export const MAX_REFINE_CHARS = 20_000;
/** Total word-level time per override call; the rest of the hunks stay line-level. */
const REFINE_BUDGET_MS = 300;

/** Offsets of the start of every line. A trailing "\n" yields a final empty line (as CodeMirror counts). */
export function lineStarts(s: string): number[] {
  const starts = [0];
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

/**
 * True if flat hunks `[aStart, aEnd, bStart, bEnd, ...]` are well formed for documents with
 * `linesA` / `linesB` lines (CodeMirror count: "a\n" has 2 lines): ordered, non-overlapping,
 * end >= start, end <= line count.
 */
export function hunksValid(linesA: number, linesB: number, hunks: ArrayLike<number>): boolean {
  if (hunks.length % 4 !== 0) return false;
  let pa = 0;
  let pb = 0;
  for (let i = 0; i < hunks.length; i += 4) {
    const [fa, ta, fb, tb] = [hunks[i], hunks[i + 1], hunks[i + 2], hunks[i + 3]];
    if (![fa, ta, fb, tb].every(Number.isInteger)) return false;
    if (fa < pa || fb < pb || ta < fa || tb < fb || ta > linesA || tb > linesB) return false;
    pa = ta;
    pb = tb;
  }
  return true;
}

/**
 * Converts flat hunks (0-based CodeMirror line indices, end exclusive) to offset `Change`s.
 * A line index equal to the line count maps to the end of the document.
 *
 * Hunks that do not fit the documents (an engine bug, or documents that changed after the diff
 * was computed) are reported and replaced by a fresh JS line diff; nothing is clamped silently.
 */
export function changesFromHunks(
  a: string,
  b: string,
  hunks: ArrayLike<number>,
  options: DiffOptions = NO_DIFF_OPTIONS,
): Change[] {
  const sa = lineStarts(a);
  const sb = lineStarts(b);
  if (!hunksValid(sa.length, sb.length, hunks)) {
    console.warn("[naran] line hunks do not fit the documents; recomputing the line diff in JS");
    hunks = diffLinesWith(a, b, options);
  }
  const offA = (l: number) => (l < sa.length ? sa[l] : a.length);
  const offB = (l: number) => (l < sb.length ? sb[l] : b.length);
  const started = Date.now();
  const out: Change[] = [];
  for (let i = 0; i + 3 < hunks.length; i += 4) {
    const fA = offA(hunks[i]);
    const tA = offA(hunks[i + 1]);
    const fB = offB(hunks[i + 2]);
    const tB = offB(hunks[i + 3]);
    const small = tA - fA + (tB - fB) <= MAX_REFINE_CHARS && Date.now() - started < REFINE_BUDGET_MS;
    if (fA === tA || fB === tB || !small) {
      out.push(new Change(fA, tA, fB, tB));
      continue;
    }
    // Ignored differences must not be highlighted inside a changed range either: fold case
    // (length-preserving) before the word diff and drop whitespace-only or blank-line changes after it.
    let wa = a.slice(fA, tA);
    let wb = b.slice(fB, tB);
    const sliceA = wa;
    const sliceB = wb;
    if (options.ignoreCase) {
      wa = foldCase(wa);
      wb = foldCase(wb);
    }
    let words = presentableDiff(wa, wb, WORD_DIFF);
    if (hasDiffOptions(options)) {
      words = words.filter((c) => !isIgnoredChange(sliceA.slice(c.fromA, c.toA), sliceB.slice(c.fromB, c.toB), options));
    }
    if (words.length === 0) {
      out.push(new Change(fA, tA, fB, tB));
      continue;
    }
    for (const c of words) out.push(new Change(c.fromA + fA, c.toA + fA, c.fromB + fB, c.toB + fB));
  }
  return out;
}

/**
 * Builds a `diffConfig.override`. The precomputed Rust result is returned for the exact initial
 * documents; later calls (edits re-diff the affected region) use the JS line diff, under the same options.
 */
export function makeOverride(a: string, b: string, hunks: ArrayLike<number>, options: DiffOptions = NO_DIFF_OPTIONS) {
  let pre: readonly Change[] | null = null;
  return (x: string, y: string): readonly Change[] => {
    if (x.length === a.length && y.length === b.length && x === a && y === b) {
      return (pre ??= changesFromHunks(a, b, hunks, options));
    }
    return changesFromHunks(x, y, diffLinesWith(x, y, options), options);
  };
}
