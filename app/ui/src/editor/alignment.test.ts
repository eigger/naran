import { describe, expect, it } from "vitest";
import { blankPads, needsAlign } from "./alignment";
import { diffLinesWith } from "./diffOptions";

const blank = { ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: true };
const pads = (a: string, b: string) => {
  const la = a.split("\n");
  const lb = b.split("\n");
  return blankPads(la, lb, diffLinesWith(a, b, blank));
};

describe("blankPads", () => {
  it("needs no padding when the blank lines match", () => {
    expect(pads("a\n\nb", "a\n\nb")).toEqual({ a: [], b: [] });
  });

  it("pads the side with fewer blank lines before its next kept line", () => {
    expect(pads("a\n\n\nb", "a\nb")).toEqual({ a: [], b: [[1, 2]] });
    expect(pads("a\nb", "a\n\nb")).toEqual({ a: [[1, 1]], b: [] });
  });

  it("handles blank lines at the start and the end (end padding goes after the last line)", () => {
    expect(pads("\n\na\nb", "a\nb")).toEqual({ a: [], b: [[0, 2]] });
    expect(pads("a\nb\n\n\n", "a\nb")).toEqual({ a: [], b: [[2, 3]] });
  });

  it("aligns files that differ only in blank lines, all the way to the end", () => {
    const a = "x\n\ny\n\nz\n";
    const b = "x\ny\nz\n";
    const { a: pa, b: pb } = pads(a, b);
    // Every gap is balanced: total lines plus padding is the same on both sides.
    const total = (text: string, p: Array<[number, number]>) => text.split("\n").length + p.reduce((n, x) => n + x[1], 0);
    expect(total(a, pa)).toBe(total(b, pb));
    expect(pa).toEqual([]);
    expect(pb).toEqual([[1, 1], [2, 1]]);
  });

  it("keeps lines of a real change aligned by leaving them to MergeView", () => {
    // a: a,"",X,"",b   b: a,Y,b  -> hunk X/Y; the blank lines around it are padded on B.
    expect(pads("a\n\nX\n\nb", "a\nY\nb")).toEqual({ a: [], b: [[1, 1], [2, 1]] });
  });

  it("whitespace-only lines count as blank", () => {
    expect(pads("a\n   \nb", "a\nb")).toEqual({ a: [], b: [[1, 1]] });
  });
});

describe("needsAlign", () => {
  const chunks = [{}];
  const base = { docChanged: false, chunks, lastChunks: chunks, lineHeight: 18, lastLineHeight: 18 };
  it("skips scrolling, selection and focus updates (nothing changed)", () => {
    expect(needsAlign(base)).toBe(false);
  });
  it("recomputes after edits, new chunks, or a new line height", () => {
    expect(needsAlign({ ...base, docChanged: true })).toBe(true);
    expect(needsAlign({ ...base, chunks: [{}] })).toBe(true);
    expect(needsAlign({ ...base, lineHeight: 20 })).toBe(true);
  });
});
