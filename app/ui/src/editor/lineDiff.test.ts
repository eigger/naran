import { describe, expect, it } from "vitest";
import { Chunk } from "@codemirror/merge";
import { ChangeSet, Text } from "@codemirror/state";
import { diffLineArrays, diffLines } from "./lineDiff";
import { makeOverride } from "./hunks";

/** Applies hunks to `a` and checks that the result equals `b` (the hunks form a valid edit script). */
function applyHunks(a: string[], b: string[], hunks: number[]): string[] {
  const out: string[] = [];
  let pa = 0;
  for (let i = 0; i < hunks.length; i += 4) {
    for (; pa < hunks[i]; pa++) out.push(a[pa]);
    for (let j = hunks[i + 2]; j < hunks[i + 3]; j++) out.push(b[j]);
    pa = hunks[i + 1];
  }
  for (; pa < a.length; pa++) out.push(a[pa]);
  return out;
}

const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i));

function check(a: string[], b: string[]) {
  const h = diffLineArrays(a, b);
  expect(applyHunks(a, b, h)).toEqual(b);
  return h;
}

describe("diffLineArrays", () => {
  it("handles identical, empty and trivial inputs", () => {
    expect(diffLines("a\nb", "a\nb")).toEqual([]);
    expect(diffLines("", "")).toEqual([]);
    expect(diffLines("", "x")).toEqual([0, 1, 0, 1]);
    expect(diffLines("a\n", "a\nb\n")).toEqual([1, 1, 1, 2]);
  });

  it("finds a single modified and a single inserted line", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([1, 2, 1, 2]);
    expect(diffLines("a\nc", "a\nb\nc")).toEqual([1, 1, 1, 2]);
    expect(diffLines("a\nb\nc", "a\nc")).toEqual([1, 2, 1, 1]);
  });

  it("is a valid edit script for random edits", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    for (let t = 0; t < 60; t++) {
      const a = lines(40 + rnd(40), () => `l${rnd(12)}`);
      const b = a.slice();
      for (let k = 0; k < 1 + rnd(8); k++) {
        const at = rnd(b.length);
        if (rnd(2)) b.splice(at, rnd(3), ...lines(rnd(3), () => `n${rnd(5)}`));
        else b[at] = `m${rnd(9)}`;
      }
      check(a, b);
    }
  });

  it("keeps matches in a fully different block empty and fast", () => {
    const a = lines(20000, (i) => `left ${i}`);
    const b = lines(20000, (i) => `right ${i}`);
    const t0 = performance.now();
    const h = check(a, b);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(h).toEqual([0, 20000, 0, 20000]);
  });

  it("uses the patience fallback instead of one giant change when many lines differ", () => {
    // Every third line is modified: edit distance far above the Myers cap.
    const a = lines(20000, (i) => `line ${i}`);
    const b = a.map((l, i) => (i % 3 === 0 ? `${l} changed` : l));
    const t0 = performance.now();
    const h = check(a, b);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(h.length / 4).toBeGreaterThan(6000); // ~6667 separate hunks, not one block
  });

  it("copes with heavily repeated lines (no anchors)", () => {
    const a = lines(5000, (i) => (i % 2 ? "x" : "y"));
    const b = lines(5000, (i) => (i % 3 ? "x" : "z"));
    const t0 = performance.now();
    check(a, b);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("edit latency inside a big changed block (merge Chunk.updateB with the override)", () => {
  for (const n of [2000, 20000]) {
    it(`${n} fully different lines: keystroke re-diff stays fast and correct`, () => {
      const a = lines(n, (i) => `alpha line number ${i} with some text`).join("\n") + "\n";
      const b = lines(n, (i) => `bravo row ${i} of another kind`).join("\n") + "\n";
      const override = makeOverride(a, b, [0, n, 0, n]);
      const conf = { override };
      const docA = Text.of(a.split("\n"));
      let docB = Text.of(b.split("\n"));
      let chunks = Chunk.build(docA, docB, conf);
      expect(chunks.length).toBe(1);
      const times: number[] = [];
      for (let k = 0; k < 8; k++) {
        const pos = Math.floor(docB.length / 2) + k;
        const changes = ChangeSet.of({ from: pos, insert: "x" }, docB.length);
        docB = changes.apply(docB);
        const t0 = performance.now();
        chunks = Chunk.updateB(chunks, docA, docB, changes, conf);
        times.push(performance.now() - t0);
      }
      const worst = Math.max(...times);
      console.log(`[perf] ${n} lines block: worst keystroke re-diff ${worst.toFixed(1)} ms, median ${[...times].sort((x, y) => x - y)[4].toFixed(1)} ms`);
      expect(chunks.length).toBe(1);
      expect(chunks[0].fromB).toBe(0);
      expect(worst).toBeLessThan(n === 2000 ? 100 : 400);
    });
  }

  it("a single edited line in a big partly similar region is still found precisely", () => {
    const base = lines(20000, (i) => `common line ${i}`);
    const a = base.join("\n");
    const bLines = base.slice();
    bLines[10000] = "common line 10000 EDITED";
    const b = bLines.join("\n");
    const h = diffLines(a, b);
    expect(h).toEqual([10000, 10001, 10000, 10001]);
  });
});
