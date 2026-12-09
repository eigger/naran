import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { Chunk } from "@codemirror/merge";
import { diffLinesWith, type DiffOptions } from "./diffOptions";
import { diffConfigFor, mapChunks, SYNC_REDIFF_MAX_LINES, type FullRediffConfig } from "./fullRediff";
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

describe("deferred full re-diff on big documents", () => {
  const big = (n: number) => {
    const a = lines(n, (i) => `line ${i}`);
    const b = lines(n, (i) => (i === 100 || i === n - 100 ? `other ${i}` : `line ${i}`));
    return { a, b };
  };

  it("maps chunks through an edit, reports stale, and lands the real diff with fullNow", () => {
    const o = opts(true, false, false);
    const { a, b } = big(SYNC_REDIFF_MAX_LINES);
    const conf = diffConfigFor(makeOverride(a, b, diffLinesWith(a, b, o), o), o) as FullRediffConfig;
    let stale = 0;
    conf.onStale = () => stale++;
    const ta = Text.of(a.split("\n"));
    const tb = Text.of(b.split("\n"));
    const initial = Chunk.build(ta, tb, conf);
    expect(initial).toHaveLength(2);

    // An edit far from both chunks only shifts the later chunk on the edited side.
    const at = offsetOfLine(a, 5000);
    const c1 = ChangeSet.of({ from: at, insert: "x" }, ta.length);
    const mapped = Chunk.updateA(initial, c1.apply(ta), tb, c1, conf);
    expect(stale).toBe(1);
    expect(mapped).toHaveLength(2);
    expect([mapped[0].fromA, mapped[0].toA]).toEqual([initial[0].fromA, initial[0].toA]);
    expect([mapped[1].fromA, mapped[1].toA]).toEqual([initial[1].fromA + 1, initial[1].toA + 1]);
    expect([mapped[1].fromB, mapped[1].toB]).toEqual([initial[1].fromB, initial[1].toB]);

    // An edit inside a chunk keeps a valid, coarse chunk.
    const inside = ChangeSet.of({ from: initial[0].fromA + 2, insert: "yy" }, ta.length);
    const docInside = inside.apply(ta);
    const mappedInside = Chunk.updateA(initial, docInside, tb, inside, conf);
    expect(mappedInside[0].toA).toBe(initial[0].toA + 2);
    expect(mappedInside[0].precise).toBe(false);
    for (const c of mappedInside) expect(c.toA).toBeLessThanOrEqual(docInside.length + 1);

    // Landing: the same update with fullNow rebuilds from the whole documents.
    conf.fullNow = true;
    const landed = Chunk.updateA(initial, c1.apply(ta), tb, c1, conf);
    conf.fullNow = false;
    expect(landed).toHaveLength(3);
    expect(stale).toBe(2); // the landing itself does not report stale again
  });

  it("works through side B and past-the-end chunk ends", () => {
    const o = opts(true, false, false);
    const ta = Text.of(["a", "b", "c"]);
    const tb = Text.of(["a", "x", "c"]);
    const conf = diffConfigFor(makeOverride("a\nb\nc", "a\nx\nc", [1, 2, 1, 2], o), o);
    const initial = Chunk.build(ta, tb, conf);
    const changes = ChangeSet.of({ from: 0, insert: "zz" }, tb.length);
    const mapped = mapChunks(initial, changes, false, changes.apply(tb));
    expect([mapped[0].fromB, mapped[0].toB]).toEqual([initial[0].fromB + 2, initial[0].toB + 2]);
    expect([mapped[0].fromA, mapped[0].toA]).toEqual([initial[0].fromA, initial[0].toA]);
  });

  it("timing: mapping is far cheaper than the full JS diff on 100k lines", () => {
    const o = opts(true, false, true);
    const { a, b } = big(100_000);
    const hunks = diffLinesWith(a, b, o);
    const conf = diffConfigFor(makeOverride(a, b, hunks, o), o) as FullRediffConfig;
    conf.onStale = () => {};
    const ta = Text.of(a.split("\n"));
    const tb = Text.of(b.split("\n"));
    const initial = Chunk.build(ta, tb, conf);
    const changes = ChangeSet.of({ from: offsetOfLine(a, 50_000), insert: "x" }, ta.length);
    const next = changes.apply(ta);
    let t = performance.now();
    Chunk.updateA(initial, next, tb, changes, conf);
    const mapMs = performance.now() - t;
    conf.fullNow = true;
    t = performance.now();
    Chunk.updateA(initial, next, tb, changes, conf);
    const fullMs = performance.now() - t;
    console.log(`[perf] 100k lines: per-keystroke mapping ${mapMs.toFixed(2)} ms vs full JS re-diff ${fullMs.toFixed(1)} ms`);
    expect(mapMs).toBeLessThan(fullMs);
  });
});
