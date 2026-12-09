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

import {
  Annotation,
  ChangeSet,
  EditorState,
  Transaction,
  type Extension,
  type StateEffectType,
  type Text,
} from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { Change, Chunk, getOriginalDoc, updateOriginalDoc, type DiffConfig, type MergeView } from "@codemirror/merge";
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
export function mapChunks(chunks: readonly Chunk[], changes: ChangeSet, isA: boolean, doc: Text): Chunk[] {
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
    // Widen to whole lines: the built-in accept/revert and the copy code assume chunk ends sit at
    // line starts (or one past the document end), which an edit crossing a boundary can break.
    const lineStart = (pos: number) => (pos > doc.length ? pos : doc.lineAt(pos).from);
    const lineEndExclusive = (pos: number) => {
      if (pos > doc.length) return pos;
      const line = doc.lineAt(pos);
      return line.from === pos ? pos : line.to + 1;
    };
    const nf = lineStart(mapPos(from, -1));
    const nt = Math.max(nf, lineEndExclusive(mapPos(to, 1)));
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
        return mapChunks(chunks, changes, name === "updateA", (name === "updateA" ? a : b) as unknown as Text);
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

/** Marks the transactions that only swap in the recomputed chunks (no text change), for other listeners. */
export const rediffLanding = Annotation.define<boolean>();

const noHistory = [Transaction.addToHistory.of(false), rediffLanding.of(true)];

/**
 * The state effect `MergeView` uses to hand chunks to its two editors is not exported. It is
 * recognized instead on the first update after an edit: the effect whose value is the view's own
 * `chunks` array. Returns its type, or null when the update carries none.
 */
export function findSetChunks(update: ViewUpdate, chunks: readonly Chunk[]): StateEffectType<readonly Chunk[]> | null {
  for (const tr of update.transactions) {
    for (const e of tr.effects) {
      if (e.value === chunks) return (e as unknown as { type: StateEffectType<readonly Chunk[]> }).type;
    }
  }
  return null;
}

/** Split view: replaces the chunks by a fresh diff of the current documents, without touching the text. */
export function landSplit(mv: MergeView, setChunks: StateEffectType<readonly Chunk[]>, conf: DiffConfig) {
  const chunks = Chunk.build(mv.a.state.doc, mv.b.state.doc, conf);
  mv.chunks = chunks;
  mv.a.dispatch({ effects: setChunks.of(chunks), annotations: noHistory });
  mv.b.dispatch({ effects: setChunks.of(chunks), annotations: noHistory });
  // Without a text change MergeView does not re-measure, so spacers and the revert / copy buttons
  // would stay keyed to the old chunk list. `reconfigure` always ends with a forced measure.
  mv.reconfigure({});
}

/** Unified view: an empty change of the original document makes its chunk field rebuild through the wrapped update. */
export function landUnified(uv: EditorView, conf: FullRediffConfig) {
  const orig = getOriginalDoc(uv.state);
  conf.fullNow = true;
  try {
    uv.dispatch({
      effects: updateOriginalDoc.of({ doc: orig, changes: ChangeSet.empty(orig.length) }),
      annotations: noHistory,
    });
  } finally {
    conf.fullNow = false;
  }
}

/**
 * Blocks accepting / reverting a chunk (the built-in unified buttons) while the chunks are stale:
 * their ranges only approximate the texts until the full diff lands.
 */
export function staleGuard(isStale: () => boolean, onBlocked: () => void): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (isStale() && (tr.isUserEvent("accept") || tr.isUserEvent("revert"))) {
      onBlocked();
      return [];
    }
    return tr;
  });
}
