// Keeps the two panes of the split view side by side when "ignore blank lines" is on.
//
// Blank lines that exist on one side only are not part of any change, but they do take up a line of
// height, so without help the panes drift apart until the next change block. `MergeView` aligns
// only at the start of unchanged ranges and has no hook for extra spacers, so the controller adds
// its own block widgets (zero text, one line of height each) opposite the extra blank lines.

import { isBlankLine } from "./diffOptions";

/** `[line, count]`: `count` blank lines of padding go before line index `line` (`lines.length` = after the last line). */
export type Pad = [line: number, count: number];

export interface Pads {
  a: Pad[];
  b: Pad[];
}

/**
 * Padding that lines up the unchanged regions between flat hunks `[aStart, aEnd, bStart, bEnd, ...]`.
 * Inside an unchanged region both sides have the same non-blank lines in the same order; the blank
 * lines between two of them (or before the first / after the last) may differ in number, and the
 * side with fewer gets the difference as padding right before its next non-blank line.
 */
export function blankPads(a: readonly string[], b: readonly string[], hunks: ArrayLike<number>): Pads {
  const out: Pads = { a: [], b: [] };
  const kept = (lines: readonly string[], from: number, to: number) => {
    const idx: number[] = [];
    for (let i = from; i < to; i++) if (!isBlankLine(lines[i])) idx.push(i);
    return idx;
  };
  const gap = (a0: number, a1: number, b0: number, b1: number) => {
    const ka = kept(a, a0, a1);
    const kb = kept(b, b0, b1);
    if (ka.length !== kb.length) return; // not a consistent unchanged region: leave it alone
    const startsA = [a0, ...ka.map((i) => i + 1)];
    const endsA = [...ka, a1];
    const startsB = [b0, ...kb.map((i) => i + 1)];
    const endsB = [...kb, b1];
    for (let r = 0; r < endsA.length; r++) {
      const d = endsA[r] - startsA[r] - (endsB[r] - startsB[r]);
      if (d > 0) out.b.push([endsB[r], d]);
      else if (d < 0) out.a.push([endsA[r], -d]);
    }
  };
  let pa = 0;
  let pb = 0;
  for (let i = 0; i + 3 < hunks.length; i += 4) {
    gap(pa, hunks[i], pb, hunks[i + 2]);
    pa = hunks[i + 1];
    pb = hunks[i + 3];
  }
  gap(pa, a.length, pb, b.length);
  return out;
}

/**
 * Whether the pads must be recomputed after a view update. Scrolling, cursor moves and focus
 * changes must not (the computation is O(lines)): only edits, new chunks, or a new line height.
 */
export function needsAlign(s: {
  docChanged: boolean;
  chunks: unknown;
  lastChunks: unknown;
  lineHeight: number;
  lastLineHeight: number;
}): boolean {
  return s.docChanged || s.chunks !== s.lastChunks || s.lineHeight !== s.lastLineHeight;
}
