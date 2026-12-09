// Comparison options (ignore whitespace / case / blank lines), mirroring
// `naran_core::text_diff::DiffOptions`. Rust computes the initial hunks; this module is used
// for the JS line diff that re-diffs regions after edits, and for word-level refinement, so
// edited documents follow the same rules as the first comparison.

import type { DiffOptions } from "../ipc/types";
import { diffLineArrays } from "./lineDiff";

export type { DiffOptions };

export const NO_DIFF_OPTIONS: DiffOptions = { ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: false };

export function hasDiffOptions(o: DiffOptions): boolean {
  return o.ignoreWhitespace || o.ignoreCase || o.ignoreBlankLines;
}

export function sameDiffOptions(a: DiffOptions, b: DiffOptions): boolean {
  return a.ignoreWhitespace === b.ignoreWhitespace && a.ignoreCase === b.ignoreCase && a.ignoreBlankLines === b.ignoreBlankLines;
}

/** Same set as Rust's `char::is_whitespace` (Unicode White_Space), not JS `\s` (which adds U+FEFF). */
const WHITESPACE = /[\t-\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;

const stripWhitespace = (s: string) => s.replace(WHITESPACE, "");

/** Blank line: empty or whitespace only. */
export const isBlankLine = (line: string) => stripWhitespace(line) === "";

/** Comparison key of one line under the options (blank lines are handled by the caller). */
export function lineKey(line: string, o: DiffOptions): string {
  let key = line;
  if (o.ignoreWhitespace) key = stripWhitespace(key);
  if (o.ignoreCase) key = key.toLowerCase();
  return key;
}

/**
 * Line diff under the options; hunks refer to the original lines (`[aStart, aEnd, bStart, bEnd, ...]`,
 * 0-based, end exclusive). Blank lines are excluded from matching and mapped back like the Rust side:
 * a non-empty side spans its first to last kept line, an empty side sits right after the previous
 * kept line.
 */
export function diffLinesWith(a: string, b: string, o: DiffOptions): number[] {
  const la = a.split("\n");
  const lb = b.split("\n");
  const keep = (lines: string[]) => {
    const kept: number[] = [];
    const keys: string[] = [];
    lines.forEach((line, i) => {
      if (o.ignoreBlankLines && isBlankLine(line)) return;
      kept.push(i);
      keys.push(lineKey(line, o));
    });
    return { kept, keys };
  };
  const ka = keep(la);
  const kb = keep(lb);
  const compact = diffLineArrays(ka.keys, kb.keys);
  const map = (kept: number[], from: number, to: number): [number, number] => {
    const end = to > 0 ? kept[to - 1] + 1 : 0;
    return [from < to ? kept[from] : end, end];
  };
  const out: number[] = [];
  for (let i = 0; i < compact.length; i += 4) {
    out.push(...map(ka.kept, compact[i], compact[i + 1]), ...map(kb.kept, compact[i + 2], compact[i + 3]));
  }
  return out;
}

/** Lowercases without changing string length, so offsets stay valid for the original text. */
export function foldCase(s: string): string {
  let out = "";
  for (const ch of s) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

const isBlankText = (s: string) => stripWhitespace(s) === "";

/** True if a word-level change (`a` text replaced by `b` text) is only an ignored difference. */
export function isIgnoredChange(a: string, b: string, o: DiffOptions): boolean {
  let x = a;
  let y = b;
  if (o.ignoreWhitespace) {
    x = stripWhitespace(x);
    y = stripWhitespace(y);
  }
  if (o.ignoreCase) {
    x = x.toLowerCase();
    y = y.toLowerCase();
  }
  if (x === y) return true;
  // Blank lines added or removed inside a changed span.
  return o.ignoreBlankLines && isBlankText(a) && isBlankText(b) && (a.includes("\n") || b.includes("\n"));
}
