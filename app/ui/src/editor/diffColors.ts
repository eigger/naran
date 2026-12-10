import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getChunks, type Chunk } from "@codemirror/merge";
import type { MissingLinesDisplay } from "../ipc/types";
import { lineIndex, type SplitRows } from "./splitRows";

export type ChunkKind = "leftOnly" | "rightOnly" | "modified" | "different";

export function chunkKind(chunk: Chunk): ChunkKind {
  if (chunk.fromA === chunk.toA) return "rightOnly";
  if (chunk.fromB === chunk.toB) return "leftOnly";
  return "modified";
}

class MissingLines extends WidgetType {
  constructor(
    readonly before: number,
    readonly height: number,
    readonly label: string,
    readonly overlay: boolean,
    readonly display: MissingLinesDisplay,
  ) { super(); }

  eq(other: MissingLines) {
    return this.before === other.before && this.height === other.height &&
      this.label === other.label && this.overlay === other.overlay && this.display === other.display;
  }

  get estimatedHeight() { return this.overlay ? 0 : this.height; }

  toDOM() {
    const row = document.createElement("div");
    row.className = this.display === "none" ? "nr-missing-lines nr-missing-none" : "nr-missing-lines";
    row.textContent = this.display === "label" ? this.label : "";
    row.style.height = `${this.height}px`;
    if (!this.overlay) return row;
    const wrapper = document.createElement("div");
    wrapper.className = "nr-missing-overlay";
    wrapper.append(row);
    return wrapper;
  }
}

const modifiedLine = Decoration.line({ class: "nr-modified-line" });
const presentLine = Decoration.line({ class: "nr-present-line" });
const emptyRows: SplitRows = { lines: [], missing: [] };
export const setSplitRows = StateEffect.define<{ rows: SplitRows; lineHeight: number; missingDisplay: MissingLinesDisplay }>();
const splitLayout = StateField.define<{ rows: SplitRows; decorations: DecorationSet }>({
  create: () => ({ rows: emptyRows, decorations: Decoration.none }),
  update(layout, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setSplitRows)) continue;
      const { rows, lineHeight, missingDisplay } = effect.value;
      const merge = getChunks(tr.state);
      const isLeft = merge?.side === "a";
      const label = tr.state.phrase(isLeft ? "No content on the left" : "No content on the right");
      const first = merge?.chunks[0];
      const startGap = first && (isLeft ? first.fromA === 0 && first.toA === 0 : first.fromB === 0 && first.toB === 0);
      const marks = rows.missing.map(([before, count]) => {
        // Attach padding to the previous line. MergeView measures the next real line to
        // align the two panes, so placing a block on that next line counts it twice.
        const pos = before > 0 ? tr.newDoc.line(before).to : 0;
        // For an initial insertion MergeView already creates a spacer at offset zero.
        const overlay = before === 0 && (tr.newDoc.length === 0 || !!startGap);
        return Decoration.widget({
          widget: new MissingLines(before, lineHeight * count, label, overlay, missingDisplay), block: true, side: before > 0 ? 1 : -2,
        }).range(pos);
      });
      return { rows, decorations: Decoration.set(marks, true) };
    }
    return tr.docChanged ? { rows: emptyRows, decorations: Decoration.none } : layout;
  },
  provide: field => EditorView.decorations.from(field, layout => layout.decorations),
});

function splitRegion(state: EditorState, chunk: Chunk, side: "a" | "b") {
  const from = lineIndex(state.doc, side === "a" ? chunk.fromA : chunk.fromB);
  const to = lineIndex(state.doc, side === "a" ? chunk.toA : chunk.toB);
  const { rows } = state.field(splitLayout);
  const first = firstAfter(rows.lines, from, row => row[1]);
  const line = rows.lines[first];
  const gap = rows.missing[firstAfter(rows.missing, from - 1, row => row[0])];
  return {
    from,
    line: line && line[0] < to && from < to ? line : undefined,
    gap: gap && gap[0] <= to ? gap : undefined,
  };
}

function firstAfter<T>(rows: readonly T[], pos: number, key: (row: T) => number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(rows[mid]) <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function splitChunkKind(a: EditorState, b: EditorState, chunk: Chunk): ChunkKind {
  const left = splitRegion(a, chunk, "a").line;
  const right = splitRegion(b, chunk, "b").line;
  if (left && right) return left[2] === "modified" || right[2] === "modified" ? "modified" : "different";
  if (left) return "leftOnly";
  if (right) return "rightOnly";
  return chunkKind(chunk);
}

export const selectDiff = StateEffect.define<number>();
const selectedDiff = StateField.define<number>({
  create: () => -1,
  update(index, tr) {
    for (const effect of tr.effects) if (effect.is(selectDiff)) return effect.value;
    const chunks = getChunks(tr.state)?.chunks;
    return chunks ? Math.min(index, chunks.length - 1) : index;
  },
});

const currentMarker = new class extends GutterMarker {
  elementClass = "nr-current-diff";
}();

export function currentDiffGutter(side: "a" | "b", unified: boolean): Extension {
  const current = (view: EditorView, pos: number) => {
    const chunk = getChunks(view.state)?.chunks[view.state.field(selectedDiff)];
    if (!chunk) return null;
    const from = side === "a" ? chunk.fromA : chunk.fromB;
    return pos === Math.min(from, view.state.doc.length) ? chunk : null;
  };
  const targets = new WeakMap<EditorState, { row: number; missing: boolean } | null>();
  const splitTarget = (state: EditorState) => {
    if (targets.has(state)) return targets.get(state);
    const c = getChunks(state)?.chunks[state.field(selectedDiff)];
    let target = null;
    if (c) {
      const { from, line, gap } = splitRegion(state, c, side);
      if (line) target = { row: Math.max(from, line[0]), missing: false };
      if (gap && (!target || gap[0] <= target.row)) target = { row: gap[0], missing: true };
    }
    targets.set(state, target);
    return target;
  };
  return [
    selectedDiff,
    gutter({
      class: "nr-diff-gutter",
      renderEmptyElements: true,
      lineMarker(view, line) {
        if (!unified) {
          const target = splitTarget(view.state);
          return target && !target.missing && lineIndex(view.state.doc, line.from) === target.row ? currentMarker : null;
        }
        const chunk = current(view, line.from);
        // Mark the removed lines above the live document when unified view displays them.
        return chunk && chunk.fromA === chunk.toA ? currentMarker : null;
      },
      widgetMarker(view, widget, block) {
        if (!unified) {
          const target = splitTarget(view.state);
          return target?.missing && widget instanceof MissingLines && widget.before === target.row ? currentMarker : null;
        }
        const chunk = current(view, block.from);
        return chunk && chunk.fromA !== chunk.toA ? currentMarker : null;
      },
      lineMarkerChange(update) {
        return update.startState.field(selectedDiff) !== update.state.field(selectedDiff) ||
          getChunks(update.startState)?.chunks !== getChunks(update.state)?.chunks ||
          (!unified && update.startState.field(splitLayout) !== update.state.field(splitLayout));
      },
    }),
  ];
}

export function splitDiffColors(): Extension {
  const visibleRows = (view: EditorView): DecorationSet => {
    const { state, viewport } = view;
    const from = lineIndex(state.doc, viewport.from);
    const to = lineIndex(state.doc, viewport.to);
    const marks = [];
    for (const [start, end, kind] of state.field(splitLayout).rows.lines) {
      if (start > to) break;
      const decoration = kind === "modified" ? modifiedLine : presentLine;
      for (let line = Math.max(start, from); line < Math.min(end, to + 1); line++) {
        marks.push(decoration.range(state.doc.line(line + 1).from));
      }
    }
    return Decoration.set(marks);
  };

  return [
    splitLayout,
    ViewPlugin.fromClass(class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = visibleRows(view); }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged ||
            update.startState.field(splitLayout) !== update.state.field(splitLayout)) {
          this.decorations = visibleRows(update.view);
        }
      }
    }, { decorations: plugin => plugin.decorations }),
  ];
}
