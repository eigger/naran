// Full re-diff after edits when the comparison options change line lengths.
//
// `@codemirror/merge` updates chunks after an edit by re-diffing only a window of +-1000 characters
// and mapping positions across unchanged gaps as `posB = posA + offset`, which assumes unchanged
// gaps have the same character length on both sides. Ignoring whitespace, blank lines or case
// (lowercasing can change length, e.g. U+0130) breaks that assumption: lines "equal" under the
// options differ in length, so the window starts in the wrong place and produces bogus chunks or
// "Invalid position" RangeErrors.
//
// There is no public hook for the window logic, so `Chunk.updateA` / `Chunk.updateB` are wrapped
// once: a diff config carrying `fullRediff: true` makes them rebuild the chunks from the whole
// documents (through the same `override`, hence the same options). Other configs keep the stock
// behavior. This is a runtime wrap of two static methods, chosen over patch-package so there is no
// patched file in node_modules to keep in sync with the dependency.
//
// A full JS line diff costs ~100 ms on 100k lines, too slow per keystroke. Above
// `SYNC_REDIFF_MAX_LINES` the wrap therefore only maps the existing chunks through the edit
// (`mapChunks`, always valid positions) and reports `onStale`; the controller then asks Rust
// (Histogram) for the full diff after a short idle time and lands it with `fullNow`.

import { type ChangeSet } from "@codemirror/state";
import { Change, Chunk, type DiffConfig } from "@codemirror/merge";
import { NO_DIFF_OPTIONS, type DiffOptions } from "./diffOptions";

export interface FullRediffConfig extends DiffConfig {
  /** Rebuild the chunks from the whole documents on every edit. */
  fullRediff?: boolean;
  /** Rebuild now even for big documents (set while a deferred full diff is landing). */
  fullNow?: boolean;
  /** Called when a big document was only mapped and a full diff is still owed. */
  onStale?: () => void;
}

/** Combined line count above which the full re-diff is deferred instead of run per keystroke. */
export const SYNC_REDIFF_MAX_LINES = 20_000;

/** Options after which "equal" regions can have different lengths on the two sides. */
export const changesLineLengths = (o: DiffOptions) => o.ignoreWhitespace || o.ignoreBlankLines || o.ignoreCase;

/**
 * Maps chunks through an edit of one document. Chunks the edit does not touch only shift; touched
 * chunks keep their (mapped) extent with one coarse change, so every position stays valid until
 * the real diff lands.
 */
export function mapChunks(chunks: readonly Chunk[], changes: ChangeSet, isA: boolean): Chunk[] {
  const oldLen = changes.length;
  const newLen = changes.newLength;
  const edits: Array<[number, number]> = [];
  changes.iterChangedRanges((from, to) => edits.push([from, to]));
  // Positions past the end ("one unit after the last line") stay relative to the end.
  const mapPos = (pos: number, assoc: -1 | 1) => (pos > oldLen ? newLen + (pos - oldLen) : changes.mapPos(pos, assoc));
  return chunks.map((c) => {
    const [from, to] = isA ? [c.fromA, c.toA] : [c.fromB, c.toB];
    if (!edits.some(([f, t]) => f <= to && t >= from)) {
      const delta = mapPos(from, 1) - from;
      const [dA, dB] = isA ? [delta, 0] : [0, delta];
      return new Chunk(c.changes, c.fromA + dA, c.toA + dA, c.fromB + dB, c.toB + dB, c.precise);
    }
    const nf = mapPos(from, -1);
    const nt = Math.max(nf, mapPos(to, 1));
    const [fromA, toA, fromB, toB] = isA ? [nf, nt, c.fromB, c.toB] : [c.fromA, c.toA, nf, nt];
    return new Chunk([new Change(0, toA - fromA, 0, toB - fromB)], fromA, toA, fromB, toB, false);
  });
}

let installed = false;

export function installFullRediff() {
  if (installed) return;
  installed = true;
  const stock = { updateA: Chunk.updateA, updateB: Chunk.updateB };
  const wrap = (name: "updateA" | "updateB") =>
    function (
      this: unknown,
      chunks: readonly Chunk[],
      a: { lines: number },
      b: { lines: number },
      changes: ChangeSet,
      conf: FullRediffConfig,
    ) {
      if (conf?.fullRediff) {
        if (conf.fullNow || a.lines + b.lines <= SYNC_REDIFF_MAX_LINES) return Chunk.build(a as never, b as never, conf);
        conf.onStale?.();
        return mapChunks(chunks, changes, name === "updateA");
      }
      return (stock[name] as (...args: unknown[]) => readonly Chunk[]).call(Chunk, chunks, a, b, changes, conf);
    };
  (Chunk as unknown as Record<string, unknown>).updateA = wrap("updateA");
  (Chunk as unknown as Record<string, unknown>).updateB = wrap("updateB");
}

/** Diff config for `MergeView` / `unifiedMergeView`: the override, plus full re-diffs when needed. */
export function diffConfigFor(override: NonNullable<DiffConfig["override"]>, options: DiffOptions = NO_DIFF_OPTIONS): FullRediffConfig {
  installFullRediff();
  const conf: FullRediffConfig = { override };
  if (changesLineLengths(options)) conf.fullRediff = true;
  return conf;
}
