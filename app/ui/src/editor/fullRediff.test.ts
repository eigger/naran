import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { Chunk } from "@codemirror/merge";
import { diffLinesWith, type DiffOptions } from "./diffOptions";
import { diffConfigFor } from "./fullRediff";
import { makeOverride } from "./hunks";

const opts = (ignoreWhitespace: boolean, ignoreCase: boolean, ignoreBlankLines: boolean): DiffOptions => ({
  ignoreWhitespace,
  ignoreCase,
  ignoreBlankLines,
});

const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("\n");

/** Chunks of the initial documents, then the chunks after typing `ins` at `at` in document A (or B). */
function afterEdit(a: string, b: string, o: DiffOptions, at: number, ins: string, side: "A" | "B" = "A") {
  const hunks = diffLinesWith(a, b, o);
  const conf = diffConfigFor(makeOverride(a, b, hunks, o), o);
  const ta = Text.of(a.split("\n"));
  const tb = Text.of(b.split("\n"));
  const initial = Chunk.build(ta, tb, conf);
  const target = side === "A" ? ta : tb;
  const changes = ChangeSet.of({ from: at, insert: ins }, target.length);
  const next = changes.apply(target);
  const chunks =
    side === "A"
      ? Chunk.updateA(initial, next, tb, changes, conf)
      : Chunk.updateB(initial, ta, next, changes, conf);
  return { initial, chunks };
}

const offsetOfLine = (text: string, line: number) => text.split("\n").slice(0, line).join("\n").length + (line > 0 ? 1 : 0);

describe("edits with options that change line lengths (real @codemirror/merge update path)", () => {
  it("ignore whitespace: one extra space on the right, then an edit far away -> exactly one chunk", () => {
    const a = lines(3000, (i) => `line ${i}`);
    const b = lines(3000, (i) => (i === 6 ? "line  6" : `line ${i}`));
    const at = offsetOfLine(a, 1500);
    const { initial, chunks } = afterEdit(a, b, opts(true, false, false), at, "x");
    expect(initial).toHaveLength(0);
    expect(chunks).toHaveLength(1);
    expect(a.slice(at, at + 4)).toBe("line"); // the edited line is the one that differs now
  });

  it("ignore whitespace: left lines indented, edit near the end does not throw", () => {
    const a = lines(3000, (i) => `        line ${i}`);
    const b = lines(3000, (i) => `line ${i}`);
    const at = offsetOfLine(a, 2900) + 12;
    const { initial, chunks } = afterEdit(a, b, opts(true, false, false), at, "x");
    expect(initial).toHaveLength(0);
    expect(chunks).toHaveLength(1);
    // Same through side B.
    const viaB = afterEdit(a, b, opts(true, false, false), offsetOfLine(b, 2900) + 2, "x", "B");
    expect(viaB.chunks).toHaveLength(1);
  });

  it("ignore blank lines: a blank line after every left line, edit near the end", () => {
    const a = lines(3000, (i) => `line ${i}\n`);
    const b = lines(3000, (i) => `line ${i}`);
    const at = offsetOfLine(a, 5800) + 2;
    const { initial, chunks } = afterEdit(a, b, opts(false, false, true), at, "x");
    expect(initial).toHaveLength(0);
    expect(chunks).toHaveLength(1);
  });

  it("ignore blank lines and whitespace together", () => {
    const a = lines(2000, (i) => `    line ${i}\n  `);
    const b = lines(2000, (i) => `line ${i}`);
    const { chunks } = afterEdit(a, b, opts(true, false, true), offsetOfLine(a, 3500) + 6, "x");
    expect(chunks).toHaveLength(1);
  });

  it("ignore case: same lengths, the window update stays correct", () => {
    const a = lines(3000, (i) => `Line ${i}`);
    const b = lines(3000, (i) => (i === 6 ? "LINE 6" : `Line ${i}`));
    const { initial, chunks } = afterEdit(a, b, opts(false, true, false), offsetOfLine(a, 1500), "x");
    expect(initial).toHaveLength(0);
    expect(chunks).toHaveLength(1);
  });

  it("without full re-diff the stock window update is what breaks (documents the reason)", () => {
    const a = lines(3000, (i) => `line ${i}`);
    const b = lines(3000, (i) => (i === 6 ? "line  6" : `line ${i}`));
    const o = opts(true, false, false);
    const conf = { override: makeOverride(a, b, [], o) }; // no fullRediff flag
    const ta = Text.of(a.split("\n"));
    const tb = Text.of(b.split("\n"));
    const initial = Chunk.build(ta, tb, conf);
    const changes = ChangeSet.of({ from: offsetOfLine(a, 1500), insert: "x" }, ta.length);
    const stock = Chunk.updateA(initial, changes.apply(ta), tb, changes, conf);
    expect(stock.length).toBeGreaterThan(1);
  });
});
