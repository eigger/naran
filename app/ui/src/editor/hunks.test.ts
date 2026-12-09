import { describe, expect, it, vi } from "vitest";
import { diffLinesWith } from "./diffOptions";
import { changesFromHunks, hunksValid, lineStarts, makeOverride } from "./hunks";

const spans = (cs: ReturnType<typeof changesFromHunks>) => cs.map((c) => [c.fromA, c.toA, c.fromB, c.toB]);

describe("hunksValid", () => {
  it("accepts ordered in-range hunks and rejects the rest", () => {
    expect(hunksValid(3, 3, [])).toBe(true);
    expect(hunksValid(3, 3, [1, 2, 1, 3])).toBe(true);
    expect(hunksValid(3, 3, [1, 4, 1, 3])).toBe(false);
    expect(hunksValid(3, 3, [2, 3, 2, 3, 1, 2, 1, 2])).toBe(false);
    expect(hunksValid(3, 3, [1, 2, 1])).toBe(false);
  });
});

describe("lineStarts", () => {
  it("counts a trailing newline as an extra empty line (CodeMirror style)", () => {
    expect(lineStarts("a\nb\n")).toEqual([0, 2, 4]);
    expect(lineStarts("")).toEqual([0]);
  });
});

describe("changesFromHunks", () => {
  it("returns nothing for no hunks", () => {
    expect(changesFromHunks("a\n", "a\n", [])).toEqual([]);
  });

  it("refines a modified line to the changed word only", () => {
    const a = "keep\nhello world\nend\n";
    const b = "keep\nhello there\nend\n";
    const out = changesFromHunks(a, b, [1, 2, 1, 2]);
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) {
      expect(c.fromA).toBeGreaterThanOrEqual(5);
      expect(c.toA).toBeLessThanOrEqual(17);
      expect(a.slice(c.fromA, c.toA)).not.toContain("keep");
    }
  });

  it("keeps pure insertions and deletions as line ranges", () => {
    const a = "x\ny\n";
    const b = "x\nnew\ny\n";
    expect(spans(changesFromHunks(a, b, [1, 1, 1, 2]))).toEqual([[2, 2, 2, 6]]);
    expect(spans(changesFromHunks(b, a, [1, 2, 1, 1]))).toEqual([[2, 6, 2, 2]]);
  });

  it("falls back to a JS line diff (loudly) for hunks that do not fit the documents", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = "x\ny";
    const b = "x\n";
    const out = changesFromHunks(a, b, [1, 99, 1, 99]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) {
      expect(c.toA).toBeLessThanOrEqual(a.length);
      expect(c.toB).toBeLessThanOrEqual(b.length);
    }
  });

  it("maps a hunk ending at the line count to the end of the document", () => {
    // "a\nb" has 2 lines; a hunk replacing the last line ends at line 2 == end of the document.
    expect(spans(changesFromHunks("a\nb", "a\nc", [1, 2, 1, 2])).at(-1)?.[1]).toBe(3);
  });

  it("does not word-refine huge hunks", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `left line ${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `right line ${i}`).join("\n");
    const out = changesFromHunks(a, b, [0, 3000, 0, 3000]);
    expect(spans(out)).toEqual([[0, a.length, 0, b.length]]);
  });

  it("handles an insertion at the very end of the left document", () => {
    const a = "x\n";
    const b = "x\ny\n";
    expect(spans(changesFromHunks(a, b, [1, 1, 1, 2]))).toEqual([[2, 2, 2, 4]]);
  });
});

describe("makeOverride", () => {
  it("returns the precomputed result for the initial docs and re-diffs other inputs", () => {
    const a = "one\ntwo\n";
    const b = "one\n2\n";
    const o = makeOverride(a, b, [1, 2, 1, 2]);
    expect(o(a, b)).toBe(o(a, b));
    expect(o("abc", "abd").length).toBeGreaterThan(0);
    // Re-diffs of other texts (after edits) are line based plus word refinement.
    const c = o("one\nthree\nx\n", "one\nthree!\nx\n");
    expect(c.length).toBeGreaterThan(0);
    for (const ch of c) expect(ch.fromA).toBeGreaterThanOrEqual(4);
  });
});

describe("comparison options", () => {
  const ci = { ignoreWhitespace: false, ignoreCase: true, ignoreBlankLines: false };
  const ws = { ignoreWhitespace: true, ignoreCase: false, ignoreBlankLines: false };
  const blank = { ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: true };

  it("does not highlight case-only differences inside a changed line", () => {
    const a = "Hello World foo\n";
    const b = "hello WORLD bar\n";
    const plain = spans(changesFromHunks(a, b, [0, 1, 0, 1]));
    const folded = spans(changesFromHunks(a, b, [0, 1, 0, 1], ci));
    expect(Math.min(...plain.map((c) => c[0]))).toBeLessThan(12); // case differences are highlighted
    // Only "foo" -> "bar" remains highlighted.
    for (const [fromA] of folded) expect(fromA).toBeGreaterThanOrEqual(12);
    expect(folded.length).toBeGreaterThan(0);
    for (const [, toA] of folded) expect(toA).toBeLessThanOrEqual(15);
  });

  it("does not highlight whitespace-only differences inside a changed line", () => {
    const a = "a  b c\n";
    const b = "ab  d\n";
    const out = changesFromHunks(a, b, [0, 1, 0, 1], ws);
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) expect(a.slice(c.fromA, c.toA).trim()).not.toBe("");
  });

  it("falls back to the whole hunk if every word change is ignorable", () => {
    const out = changesFromHunks("x\nA\n", "x\na\n", [1, 2, 1, 2], ci);
    expect(spans(out)).toEqual([[2, 4, 2, 4]]);
  });

  it("re-diffs edited documents under the same options", () => {
    const override = makeOverride("a\nb\n", "a\nb\n", [], blank);
    // Edited right side gets blank lines: still no change.
    expect(override("a\nb\n", "a\n\nb\n\n")).toEqual([]);
    // A real edit is found, blank lines around it are not part of the change.
    const out = override("a\n\nb\n", "a\nB\n");
    expect(out.length).toBeGreaterThan(0);
    expect(diffLinesWith("a\n\nb\n", "a\nB\n", blank)).toEqual([2, 3, 1, 2]);
    const noBlank = makeOverride("a\n", "a\n", [], ws);
    expect(noBlank("a b\n", "ab\n")).toEqual([]);
  });
});
