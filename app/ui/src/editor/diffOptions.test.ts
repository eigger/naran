import { describe, expect, it } from "vitest";
import { diffLinesWith, foldCase, isBlankLine, isIgnoredChange, lineKey, NO_DIFF_OPTIONS, type DiffOptions } from "./diffOptions";
import { diffLines } from "./lineDiff";

const opts = (ignoreWhitespace: boolean, ignoreCase: boolean, ignoreBlankLines: boolean): DiffOptions => ({
  ignoreWhitespace,
  ignoreCase,
  ignoreBlankLines,
});

describe("lineKey / isBlankLine", () => {
  it("normalizes by the options", () => {
    expect(lineKey("  Foo \tBar ", opts(true, false, false))).toBe("FooBar");
    expect(lineKey("  Foo Bar", opts(false, true, false))).toBe("  foo bar");
    expect(lineKey("A\u00a0B\u3000C", opts(true, true, false))).toBe("abc");
  });
  it("treats whitespace-only lines (including a stray CR) as blank", () => {
    expect(isBlankLine("")).toBe(true);
    expect(isBlankLine(" \t\r")).toBe(true);
    expect(isBlankLine(" x ")).toBe(false);
  });
});

describe("diffLinesWith", () => {
  it("matches the plain diff without options", () => {
    expect(diffLinesWith("a\nb\nc", "a\nB\nc", NO_DIFF_OPTIONS)).toEqual(diffLines("a\nb\nc", "a\nB\nc"));
  });

  it("ignores whitespace-only and case-only differences", () => {
    expect(diffLinesWith("a  b\n\tc\n", "ab\nc  \n", opts(true, false, false))).toEqual([]);
    expect(diffLinesWith("Hello\nWORLD", "hello\nworld", opts(false, true, false))).toEqual([]);
    expect(diffLinesWith("Foo  Bar\n", "fooBAR\n", opts(true, true, false))).toEqual([]);
    expect(diffLinesWith("a b\n", "ab\n", opts(false, true, false))).toEqual([0, 1, 0, 1]);
    expect(diffLinesWith("a\nc\n", "A\nd\n", opts(false, true, false))).toEqual([1, 2, 1, 2]);
  });

  it("ignores blank lines at start, middle and end", () => {
    const o = opts(false, false, true);
    expect(diffLinesWith("a\n\nb", "a\nb", o)).toEqual([]);
    expect(diffLinesWith("\n\na\nb\n\n", "a\nb", o)).toEqual([]);
    expect(diffLinesWith("a\nb", "a\nb\n", o)).toEqual([]);
    expect(diffLinesWith("\n\n", "", o)).toEqual([]);
    expect(diffLinesWith("x\r\n\r\ny\r\n", "x\r\ny\r\n", o)).toEqual([]);
  });

  it("maps hunks back to original line numbers (same as the Rust engine)", () => {
    const o = opts(false, false, true);
    expect(diffLinesWith("a\n\nX\n\nb", "a\nY\nb", o)).toEqual([2, 3, 1, 2]);
    expect(diffLinesWith("a\n\nb", "a\nNEW\nb", o)).toEqual([1, 1, 1, 2]);
    expect(diffLinesWith("a\nNEW\n\nb", "a\nb", o)).toEqual([1, 2, 1, 1]);
    expect(diffLinesWith("a\nX\n\nY\nb", "a\nZ\nb", o)).toEqual([1, 4, 1, 2]);
    expect(diffLinesWith("", "\n x\n\ny\n", o)).toEqual([0, 0, 1, 4]);
    expect(diffLinesWith("\n\n", "x", o)).toEqual([0, 0, 0, 1]);
  });

  it("combines all options", () => {
    const a = "  Alpha  \n\nBeta\n\n\nGamma\n";
    const b = "alpha\nBETA\n\ngamma changed\n";
    expect(diffLinesWith(a, b, opts(true, true, true))).toEqual([5, 6, 3, 4]);
  });

  it("always returns ordered hunks inside the documents", () => {
    const pool = ["alpha", "Alpha", "al pha", "beta", "", "  ", "gamma", "\r"];
    let x = 7;
    const rnd = (m: number) => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return (x >>> 8) % m;
    };
    const make = () => Array.from({ length: rnd(14) }, () => pool[rnd(pool.length)]).join("\n");
    for (let i = 0; i < 300; i++) {
      const a = make();
      const b = make();
      const h = diffLinesWith(a, b, opts(i % 2 === 1, Math.floor(i / 2) % 2 === 1, Math.floor(i / 4) % 2 === 1));
      let pa = 0;
      let pb = 0;
      for (let k = 0; k < h.length; k += 4) {
        expect(h[k]).toBeGreaterThanOrEqual(pa);
        expect(h[k + 2]).toBeGreaterThanOrEqual(pb);
        expect(h[k + 1]).toBeGreaterThanOrEqual(h[k]);
        expect(h[k + 3]).toBeGreaterThanOrEqual(h[k + 2]);
        [pa, pb] = [h[k + 1], h[k + 3]];
      }
      expect(pa).toBeLessThanOrEqual(a.split("\n").length);
      expect(pb).toBeLessThanOrEqual(b.split("\n").length);
    }
  });
});

describe("word-level helpers", () => {
  it("foldCase keeps the string length", () => {
    expect(foldCase("ABC Straße")).toBe("abc straße");
    expect(foldCase("İ").length).toBe(1);
    expect(foldCase("Ä😀B")).toBe("ä😀b");
  });

  it("isIgnoredChange drops ignored differences only", () => {
    expect(isIgnoredChange(" ", "", opts(true, false, false))).toBe(true);
    expect(isIgnoredChange(" ", "", NO_DIFF_OPTIONS)).toBe(false);
    expect(isIgnoredChange("Foo", "foo", opts(false, true, false))).toBe(true);
    expect(isIgnoredChange("Foo", "fox", opts(false, true, false))).toBe(false);
    expect(isIgnoredChange("", "\n", opts(false, false, true))).toBe(true);
    // Plain spaces are real differences when only blank lines are ignored.
    expect(isIgnoredChange("", " ", opts(false, false, true))).toBe(false);
  });
});
