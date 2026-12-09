// Full re-diff after edits when the comparison options change line lengths.
//
// `@codemirror/merge` updates chunks after an edit by re-diffing only a window of +-1000 characters
// and mapping positions across unchanged gaps as `posB = posA + offset`, which assumes unchanged
// gaps have the same character length on both sides. Ignoring whitespace or blank lines breaks that
// assumption (lines "equal" under the options differ in length), so the window starts in the wrong
// place and produces bogus chunks or "Invalid position" RangeErrors.
//
// There is no public hook for the window logic, so `Chunk.updateA` / `Chunk.updateB` are wrapped
// once: a diff config carrying `fullRediff: true` makes them rebuild the chunks from the whole
// documents (through the same `override`, hence the same options). Other configs keep the stock
// behavior. This is a runtime wrap of two static methods, chosen over patch-package so there is no
// patched file in node_modules to keep in sync with the dependency.

import { Chunk, type DiffConfig } from "@codemirror/merge";
import { NO_DIFF_OPTIONS, type DiffOptions } from "./diffOptions";

type FullConfig = DiffConfig & { fullRediff?: boolean };

/** Options after which "equal" regions can have different lengths on the two sides. */
export const changesLineLengths = (o: DiffOptions) => o.ignoreWhitespace || o.ignoreBlankLines;

let installed = false;

export function installFullRediff() {
  if (installed) return;
  installed = true;
  const stock = { updateA: Chunk.updateA, updateB: Chunk.updateB };
  const wrap = (name: "updateA" | "updateB") =>
    function (this: unknown, chunks: readonly Chunk[], a: never, b: never, changes: never, conf: FullConfig) {
      if (conf?.fullRediff) return Chunk.build(a, b, conf);
      return (stock[name] as (...args: unknown[]) => readonly Chunk[]).call(Chunk, chunks, a, b, changes, conf);
    };
  (Chunk as unknown as Record<string, unknown>).updateA = wrap("updateA");
  (Chunk as unknown as Record<string, unknown>).updateB = wrap("updateB");
}

/** Diff config for `MergeView` / `unifiedMergeView`: the override, plus full re-diffs when needed. */
export function diffConfigFor(override: NonNullable<DiffConfig["override"]>, options: DiffOptions = NO_DIFF_OPTIONS): DiffConfig {
  installFullRediff();
  const conf: FullConfig = { override };
  if (changesLineLengths(options)) conf.fullRediff = true;
  return conf;
}
