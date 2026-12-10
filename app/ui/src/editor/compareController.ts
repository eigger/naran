// Wraps CodeMirror's MergeView (split) and unifiedMergeView (unified) behind one imperative API
// used by the file compare tab.
//
// Rules from Spike 2: line hunks always come from Rust and are injected through
// `diffConfig.override`; the default diff (scanLimit 500) is never used.

import {
  ChangeSet,
  Compartment,
  EditorState,
  StateEffect,
  StateField,
  type StateEffectType,
  Text,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state";
import {
  BlockType,
  Decoration,
  EditorView,
  WidgetType,
  drawSelection,
  highlightWhitespace,
  keymap,
  lineNumbers,
  type DecorationSet,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  invertedEffects,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import {
  Change,
  Chunk,
  MergeView,
  acceptChunk,
  getChunks,
  getOriginalDoc,
  rejectChunk,
  unifiedMergeView,
  updateOriginalDoc,
} from "@codemirror/merge";
import { syntaxHighlighting, type LanguageSupport } from "@codemirror/language";
import { exceedsSyntaxLimit, syntaxStyle, type SyntaxSize } from "./language";
import { hunksValid, makeOverride } from "./hunks";
import { diffConfigFor, findSetChunks, landSplit, landUnified, staleGuard, type FullRediffConfig } from "./fullRediff";
import { blankPads, needsAlign, type Pad } from "./alignment";
import { NO_DIFF_OPTIONS, type DiffOptions } from "./diffOptions";
import { chunkKind, currentDiffGutter, selectDiff, setSplitRows, splitChunkKind, splitDiffColors, type ChunkKind } from "./diffColors";
import { lineIndex, liveLineHunks, splitRows } from "./splitRows";
import { rowCopySpecs, type LineSide, type RowCopyDir } from "./rowApply";
import { unifiedRows } from "./unifiedRows";
import { createSvgIcon } from "../components/iconPaths";
import type { MissingLinesDisplay } from "../ipc/types";

export type Mode = "split" | "unified";
export type CopyDir = RowCopyDir;

export interface DiffStats {
  added: number;
  deleted: number;
  modified: number;
}

export interface CompareSnapshot {
  dirtyLeft: boolean;
  dirtyRight: boolean;
  canUndo: boolean;
  canRedo: boolean;
  chunkCount: number;
  stats: DiffStats;
  /** 0-based index of the current difference, -1 if none selected. */
  current: number;
  line: number;
  col: number;
  /** Increments when geometry or chunks changed (minimap refresh). */
  layoutVersion: number;
  /** A full re-diff is pending (big files with length-changing options); copying is disabled. */
  rediffPending: boolean;
}

export interface Marker {
  top: number; // 0..1
  height: number; // 0..1
  kind: ChunkKind;
}

export interface ControllerOptions {
  fontSize: number;
  collapseMinLines: number;
  dark: boolean;
  showWhitespace?: boolean;
  /** Syntax highlighting on/off (default on); the language itself is set with `setLanguage`. */
  syntax?: boolean;
  /** Appearance of split view opposite-side missing-line gaps (default `label`). */
  missingLinesDisplay?: MissingLinesDisplay;
  /** The deferred full re-diff could not be applied (copy stays disabled). */
  onRediffFailed?(): void;
  /** A copy or accept was refused because the chunks are stale (a full re-diff is pending). */
  onStaleBlocked?(): void;
  /** Full re-diff of the current texts (Rust). Without it, the JS diff is used. */
  rediff?(left: string, right: string, options: DiffOptions): Promise<number[]>;
  phrases: Record<string, string>;
  onChange(s: CompareSnapshot): void;
}

/** Block padding that keeps the panes aligned around blank lines that exist on one side only. */
const setPads = StateEffect.define<DecorationSet>();
const padField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setPads)) value = e.value;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

class PadWidget extends WidgetType {
  constructor(readonly height: number) {
    super();
  }
  eq(other: PadWidget) {
    return other.height === this.height;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "nr-pad";
    el.style.height = `${this.height}px`;
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

function padDecorations(doc: Text, pads: Pad[], lineHeight: number): DecorationSet {
  const ranges = [...pads]
    .sort((x, y) => x[0] - y[0])
    .map(([line, count]) => {
      const atEnd = line >= doc.lines;
      const pos = atEnd ? doc.length : doc.line(line + 1).from;
      return Decoration.widget({ widget: new PadWidget(count * lineHeight), block: true, side: atEnd ? 1 : -1 }).range(pos);
    });
  return Decoration.set(ranges, true);
}

function lockExtension(locked: boolean): Extension {
  return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];
}

function editorTheme(fontSize: number, dark: boolean): Extension {
  return EditorView.theme(
    {
      "&": { fontSize: `${fontSize}px`, backgroundColor: "var(--bg-canvas)", color: "var(--fg-default)" },
      ".cm-content": { fontFamily: "var(--font-mono)", caretColor: "var(--fg-default)" },
      ".cm-gutters": {
        backgroundColor: "var(--bg-canvas)",
        color: "var(--fg-muted)",
        border: "none",
      },
      "&.cm-focused": { outline: "none" },
    },
    { dark },
  );
}

function sizeOf(text: string): SyntaxSize {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
  return { chars: text.length, lines };
}

export class CompareController {
  private mv: MergeView | null = null;
  private uv: EditorView | null = null;
  private lastFocused: EditorView | null = null;
  private mode: Mode = "split";
  private savedLeft = Text.empty;
  private savedRight = Text.empty;
  private building = false;
  private current = -1;
  private layoutVersion = 0;
  private theme = new Compartment();
  private phrases = new Compartment();
  private lock = new Compartment();
  private whitespace = new Compartment();
  /** One language compartment per pane: "a" is the left pane, "b" the right (or the unified) one. */
  private languageA = new Compartment();
  private languageB = new Compartment();
  private supportA: LanguageSupport | null = null;
  private supportB: LanguageSupport | null = null;
  /** What each pane's view currently has (the effective language), to skip no-op reconfigures. */
  private appliedA: LanguageSupport | null = null;
  private appliedB: LanguageSupport | null = null;
  /** Either document is above the highlight size limit (decided on every build). */
  private syntaxTooBig = false;
  /** Wraps `unifiedMergeView` so its collapse settings can be reconfigured in place. */
  private unified = new Compartment();
  private override: ((a: string, b: string) => readonly Change[]) | null = null;
  private diffConf: FullRediffConfig | null = null;
  /** True while a deferred full re-diff is owed: chunks are only mapped, copy actions are off. */
  private stale = false;
  private rediffTimer: ReturnType<typeof setTimeout> | null = null;
  private setChunksType: StateEffectType<readonly Chunk[]> | null = null;
  private lastBlockedNotice = 0;
  private alignChunks: unknown = null;
  private alignHeight: [number, number] = [0, 0];
  private diffOptions: DiffOptions = NO_DIFF_OPTIONS;
  private alignQueued = false;
  private padKey = "";
  private knownHunks: { left: Text; right: Text; hunks: ArrayLike<number> } | null = null;
  private rowLayout: {
    left: Text; right: Text; chunks: readonly Chunk[]; hunks: ArrayLike<number>; rows: ReturnType<typeof splitRows>;
  } | null = null;
  private statsCache: {
    left: Text; right: Text; chunks: readonly Chunk[]; stale: boolean; mode: Mode; stats: DiffStats;
  } | null = null;
  private indicator: HTMLElement | null = null;
  private selectedRow: { view: EditorView; side: LineSide; line: number } | null = null;
  private dead = false;
  private locked = false;
  private dirtyLeft = false;
  private dirtyRight = false;
  private opts: ControllerOptions;

  constructor(private parent: HTMLElement, opts: ControllerOptions) {
    this.opts = opts;
  }

  // --- Construction -----------------------------------------------------------------------

  /**
   * Builds (or rebuilds) the views. Text uses "\n" only, so Rust hunks are CodeMirror line
   * indices as they are. `markSaved` resets the dirty baseline to the new documents.
   */
  build(
    mode: Mode,
    left: string,
    right: string,
    hunks: ArrayLike<number>,
    markSaved: boolean,
    diffOptions: DiffOptions = NO_DIFF_OPTIONS,
  ) {
    if (this.dead) return;
    this.teardown();
    this.mode = mode;
    this.locked = false;
    this.building = true;
    this.syntaxTooBig = exceedsSyntaxLimit(sizeOf(left), sizeOf(right));
    this.appliedA = this.effective("a");
    this.appliedB = this.effective("b");
    const override = makeOverride(left, right, hunks, diffOptions);
    this.override = override;
    const diffConfig = diffConfigFor(override, diffOptions);
    this.clearStale();
    this.setChunksType = null;
    diffConfig.onStale = () => this.markStale();
    this.diffConf = diffConfig;
    this.diffOptions = diffOptions;
    this.padKey = "";
    const collapse = { margin: 3, minSize: this.opts.collapseMinLines };

    if (mode === "split") {
      this.mv = new MergeView({
        a: { doc: left, extensions: this.baseExtensions("a") },
        b: { doc: right, extensions: this.baseExtensions("b") },
        parent: this.parent,
        orientation: "a-b",
        highlightChanges: true,
        gutter: false,
        diffConfig,
        collapseUnchanged: collapse,
        revertControls: "a-to-b",
        renderRevertControl: () => this.renderChunkControls(),
      });
      this.lastFocused = this.mv.b;
      this.mountRowIndicator(this.mv);
    } else {
      this.uv = new EditorView({
        parent: this.parent,
        state: EditorState.create({
          doc: right,
          extensions: [
            ...this.baseExtensions("b"),
            // Accepting a chunk into the original (left) document is an effect, not a text
            // change of the view: record its inverse so Undo/Redo cover it.
            invertedEffects.of((tr) => {
              const out: StateEffect<unknown>[] = [];
              for (const e of tr.effects) {
                if (!e.is(updateOriginalDoc)) continue;
                const start = getOriginalDoc(tr.startState);
                out.push(updateOriginalDoc.of({ doc: start, changes: e.value.changes.invert(start) }));
              }
              return out;
            }),
            this.unified.of(this.unifiedExtension(Text.of(left.split("\n")), collapse)),
            unifiedRows({
              apply: (side, from, to, dir) => this.copyRows(side, from, to, dir),
              canApply: () => !this.locked && !this.stale,
            }),
          ],
        }),
      });
      this.lastFocused = this.uv;
    }
    this.knownHunks = { ...this.getDocs(), hunks };
    this.building = false;
    this.current = -1;
    // The baseline shares structure with the live documents (cheap eq()), not a re-split copy.
    if (markSaved) {
      this.savedLeft = this.leftDoc();
      this.savedRight = this.rightDoc();
    }
    this.refreshDirty();
    this.emit(true);
    this.align();
  }

  /** Re-aligns the split panes after the chunks or documents changed (coalesced per tick). */
  private scheduleAlign() {
    if (this.alignQueued || this.dead) return;
    this.alignQueued = true;
    queueMicrotask(() => {
      this.alignQueued = false;
      this.align();
    });
  }

  private align() {
    const mv = this.mv;
    if (!mv || this.dead || this.building) return;
    const left = mv.a.state.doc;
    const right = mv.b.state.doc;
    const { rows, hunks } = this.alignedRows(left, right, mv.chunks);
    let pads: { a: Pad[]; b: Pad[] } = { a: [], b: [] };
    if (this.diffOptions.ignoreBlankLines) {
      pads = blankPads(left.toString().split("\n"), right.toString().split("\n"), hunks);
    }
    const heights: [number, number] = [mv.a.defaultLineHeight, mv.b.defaultLineHeight];
    const missingDisplay = this.opts.missingLinesDisplay ?? "label";
    this.alignChunks = mv.chunks;
    this.alignHeight = heights;
    const key = JSON.stringify([rows.left, rows.right, pads, heights, missingDisplay, mv.a.state.phrase("No content on the left")]);
    if (key === this.padKey) return;
    this.padKey = key;
    mv.a.dispatch({ effects: [setPads.of(padDecorations(left, pads.a, heights[0])), setSplitRows.of({ rows: rows.left, lineHeight: heights[0], missingDisplay })] });
    mv.b.dispatch({ effects: [setPads.of(padDecorations(right, pads.b, heights[1])), setSplitRows.of({ rows: rows.right, lineHeight: heights[1], missingDisplay })] });
    this.measureRowIndicator();
  }

  private alignedRows(left: Text, right: Text, chunks: readonly Chunk[]) {
    const cached = this.rowLayout;
    if (cached?.left === left && cached.right === right && cached.chunks === chunks) return cached;
    const known = this.knownHunks;
    const hunks = known?.left === left && known.right === right && hunksValid(left.lines, right.lines, known.hunks)
      ? known.hunks
      : liveLineHunks(left, right, chunks, this.diffOptions);
    const rows = splitRows(left, right, hunks, this.diffOptions);
    return this.rowLayout = { left, right, chunks, hunks, rows };
  }

  private unifiedExtension(original: Text, collapse: { margin: number; minSize: number }): Extension {
    return unifiedMergeView({
      original,
      gutter: false,
      highlightChanges: true,
      mergeControls: true,
      diffConfig: this.diffConf!,
      collapseUnchanged: collapse,
    });
  }

  private baseExtensions(side: "a" | "b"): Extension[] {
    return [
      currentDiffGutter(side, this.mode === "unified"),
      lineNumbers(),
      drawSelection(),
      history(),
      search({ top: true }),
      keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorState.tabSize.of(4),
      this.lock.of(lockExtension(this.locked)),
      this.theme.of(editorTheme(this.opts.fontSize, this.opts.dark)),
      this.whitespace.of(this.opts.showWhitespace ? highlightWhitespace() : []),
      (side === "a" ? this.languageA : this.languageB).of(this.syntaxExtension(side)),
      this.phrases.of(EditorState.phrases.of(this.opts.phrases)),
      this.mode === "split" ? [splitDiffColors(), EditorView.domEventHandlers({
        click: (event, view) => this.selectSplitRow(event, view, side),
      })] : [],
      padField,
      staleGuard(() => this.stale, () => this.notifyStaleBlocked()),
      EditorView.updateListener.of((u) => {
        if (this.building) return;
        if (this.mv && u.docChanged) this.padKey = "";
        if (this.selectedRow && (u.docChanged || getChunks(u.startState)?.chunks !== getChunks(u.state)?.chunks)) {
          this.hideRowIndicator();
        } else if (this.selectedRow && (u.geometryChanged || u.viewportChanged)) {
          this.measureRowIndicator();
        }
        // Padding-only transactions must not trigger another alignment pass.
        if (!u.docChanged && u.transactions.length > 0 && u.transactions.every((tr) =>
          tr.effects.length > 0 && tr.effects.every((e) => e.is(setPads) || e.is(setSplitRows)))) return;
        const mv = this.mv;
        if (mv && !this.setChunksType) this.setChunksType = findSetChunks(u, mv.chunks);
        if (
          mv &&
          !this.stale &&
          needsAlign({
            docChanged: u.docChanged,
            chunks: mv.chunks,
            lastChunks: this.alignChunks,
            lineHeight: u.view.defaultLineHeight,
            lastLineHeight: this.alignHeight[u.view === mv.a ? 0 : 1],
          })
        ) {
          this.scheduleAlign();
        }
        if (u.focusChanged && u.view.hasFocus) this.lastFocused = u.view;
        if (u.docChanged || u.transactions.some((tr) => tr.effects.length > 0)) this.refreshDirty();
        this.emit(u.docChanged || u.geometryChanged);
      }),
    ];
  }

  private renderChunkControls(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "nr-chunk-ctl";
    const mk = (dir: CopyDir) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.dir = dir;
      b.append(createSvgIcon(document, dir === "ltr" ? "doubleArrowRight" : "doubleArrowLeft", 12));
      const phrase = dir === "ltr" ? "Apply block to the right" : "Apply block to the left";
      b.title = this.opts.phrases[phrase] ?? phrase;
      b.setAttribute("aria-label", b.title);
      b.tabIndex = -1;
      b.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation(); // keep MergeView's built-in one-way revert from firing
        this.copyChunk(Number(wrap.dataset.chunk), dir);
      });
      return b;
    };
    wrap.append(mk("ltr"), mk("rtl"));
    return wrap;
  }

  private mountRowIndicator(mv: MergeView) {
    const gutter = mv.dom.querySelector(".cm-merge-revert");
    if (!gutter?.parentElement) return;
    const indicator = gutter.ownerDocument.createElement("div");
    indicator.className = "nr-row-ctl";
    indicator.hidden = true;
    const button = gutter.ownerDocument.createElement("button");
    button.type = "button";
    button.addEventListener("click", () => {
      const row = this.selectedRow;
      if (row) this.copyRows(row.side, row.line, row.line + 1, row.side === "a" ? "ltr" : "rtl");
    });
    indicator.append(button);
    // MergeView manages every child of its revert gutter. Keep the row controls alongside it.
    gutter.parentElement.append(indicator);
    this.indicator = indicator;
  }

  private selectSplitRow(event: MouseEvent, view: EditorView, side: LineSide) {
    if (!this.mv || !this.indicator || this.locked || this.stale || event.button !== 0) return false;
    const target = event.target instanceof Element ? event.target : null;
    const node = target?.closest(".cm-line");
    if (!node || !view.contentDOM.contains(node)) {
      this.hideRowIndicator();
      return false;
    }
    const line = lineIndex(view.state.doc, view.posAtDOM(node));
    const { left, right } = this.getDocs();
    const { rows: layout } = this.alignedRows(left, right, this.mv.chunks);
    const changed = (side === "a" ? layout.left : layout.right).lines;
    if (!changed.some(([from, to]) => from <= line && line < to)) {
      this.hideRowIndicator();
      return false;
    }
    this.selectedRow = { view, side, line };
    const dir: RowCopyDir = side === "a" ? "ltr" : "rtl";
    const button = this.indicator.querySelector("button")!;
    button.dataset.dir = dir;
    button.replaceChildren(createSvgIcon(view.dom.ownerDocument, dir === "ltr" ? "arrowRight" : "arrowLeft", 12));
    button.title = view.state.phrase(dir === "ltr" ? "Apply this line to the right" : "Apply this line to the left");
    button.setAttribute("aria-label", button.title);
    this.indicator.hidden = false;
    this.measureRowIndicator();
    return false;
  }

  private hideRowIndicator() {
    this.selectedRow = null;
    if (this.indicator) this.indicator.hidden = true;
  }

  private measureRowIndicator() {
    const row = this.selectedRow;
    const indicator = this.indicator;
    if (!row || !indicator) return;
    const { view, line } = row;
    view.requestMeasure({
      key: indicator,
      read: () => {
        if (this.selectedRow !== row || !indicator.parentElement) return null;
        const pos = view.state.doc.line(line + 1).from;
        const block = view.lineBlockAt(pos);
        const textBlock = Array.isArray(block.type) ? block.type.find(part => part.type === BlockType.Text) : block;
        const parentRect = indicator.parentElement.getBoundingClientRect();
        const gutterRect = this.mv?.dom.querySelector(".cm-merge-revert")?.getBoundingClientRect();
        const left = gutterRect && gutterRect.width > 0 ? gutterRect.left - parentRect.left + 45 : null;
        return {
          top: view.documentTop + (textBlock ?? block).top - parentRect.top,
          left,
        };
      },
      write: (pos) => {
        if (pos !== null && this.selectedRow === row) {
          indicator.style.top = pos.top + "px";
          if (pos.left !== null) indicator.style.left = pos.left + "px";
        }
      },
    });
  }

  // --- Deferred full re-diff (big files, options that change line lengths) ------------------------

  private markStale() {
    this.stale = true;
    this.hideRowIndicator();
    if (this.rediffTimer) clearTimeout(this.rediffTimer);
    this.rediffTimer = setTimeout(() => void this.landRediff(), 250);
  }

  private clearStale() {
    this.stale = false;
    if (this.rediffTimer) clearTimeout(this.rediffTimer);
    this.rediffTimer = null;
  }

  private notifyStaleBlocked() {
    const now = Date.now();
    if (now - this.lastBlockedNotice < 1500) return;
    this.lastBlockedNotice = now;
    this.opts.onStaleBlocked?.();
  }

  private composing(): boolean {
    return this.views().some((v) => v.composing);
  }

  /**
   * Computes the full diff of the current texts and swaps it in once the user paused typing. The
   * text is never touched (an edit-like trick would remap the undo history); only the chunks change.
   */
  private async landRediff() {
    this.rediffTimer = null;
    const conf = this.diffConf;
    if (this.dead || !this.stale || !conf) return;
    if (this.building || this.composing()) return void this.markStale(); // IME composition in progress
    const docs = this.getDocs();
    const options = this.diffOptions;
    let hunks: number[] | null = null;
    try {
      if (this.opts.rediff) hunks = await this.opts.rediff(docs.left.toString(), docs.right.toString(), options);
    } catch {
      hunks = null; // fall back to the JS diff
    }
    if (this.dead || this.diffConf !== conf || !this.stale) return;
    const now = this.getDocs();
    if (!now.left.eq(docs.left) || !now.right.eq(docs.right) || this.composing()) return void this.markStale();
    if (hunks) conf.override = makeOverride(docs.left.toString(), docs.right.toString(), hunks, options);
    if (hunks) this.knownHunks = { ...docs, hunks };
    if (this.mv) {
      if (!this.setChunksType) {
        console.error("[naran] cannot land the full re-diff: MergeView's chunk effect was not seen");
        this.opts.onRediffFailed?.();
        return; // stay stale (copy stays off) rather than act on approximate chunks
      }
      landSplit(this.mv, this.setChunksType, conf);
    } else if (this.uv) {
      landUnified(this.uv, conf);
    }
    this.clearStale();
    this.scheduleAlign();
    this.emit(true);
  }

  private teardown() {
    this.hideRowIndicator();
    this.indicator = null;
    this.rowLayout = null;
    this.statsCache = null;
    this.knownHunks = null;
    this.mv?.destroy();
    this.uv?.destroy();
    this.mv = null;
    this.uv = null;
    this.parent.replaceChildren();
  }

  destroy() {
    this.dead = true;
    this.clearStale();
    this.teardown();
  }

  /** Blocks typing while an async re-diff/reload is in flight so no keystroke is lost. */
  setLocked(locked: boolean) {
    this.locked = locked;
    if (locked) this.hideRowIndicator();
    for (const v of this.views()) v.dispatch({ effects: this.lock.reconfigure(lockExtension(locked)) });
  }

  /** True if any view has undo or redo history. */
  hasHistory(): boolean {
    return this.views().some((v) => undoDepth(v.state) > 0 || redoDepth(v.state) > 0);
  }

  /** Cursor and focus of the last focused view, to put back after the views were rebuilt. */
  captureViewState(): { index: number; anchor: number; head: number; focused: boolean } | null {
    const view = this.lastFocused;
    const index = view ? this.views().indexOf(view) : -1;
    if (!view || index < 0) return null;
    const { anchor, head } = view.state.selection.main;
    return { index, anchor, head, focused: view.hasFocus };
  }

  restoreViewState(state: { index: number; anchor: number; head: number; focused: boolean }) {
    const view = this.views()[state.index];
    if (!view) return;
    const max = view.state.doc.length;
    view.dispatch({ selection: { anchor: Math.min(state.anchor, max), head: Math.min(state.head, max) } });
    this.lastFocused = view;
    if (state.focused) view.focus();
  }

  // --- Accessors --------------------------------------------------------------------------

  get currentMode(): Mode {
    return this.mode;
  }

  get scroller(): HTMLElement | null {
    return this.mv ? this.mv.dom : this.uv ? this.uv.scrollDOM : null;
  }

  private views(): EditorView[] {
    return this.mv ? [this.mv.a, this.mv.b] : this.uv ? [this.uv] : [];
  }

  private rightView(): EditorView | null {
    return this.mv ? this.mv.b : this.uv;
  }

  private leftDoc(): Text {
    return this.mv ? this.mv.a.state.doc : this.uv ? getOriginalDoc(this.uv.state) : Text.empty;
  }

  private rightDoc(): Text {
    return this.rightView()?.state.doc ?? Text.empty;
  }

  /** Immutable snapshots of both documents (cheap; safe to hold across awaits). */
  getDocs(): { left: Text; right: Text } {
    return { left: this.leftDoc(), right: this.rightDoc() };
  }

  getTexts(): { left: string; right: string } {
    const d = this.getDocs();
    return { left: d.left.toString(), right: d.right.toString() };
  }

  private chunks(): readonly Chunk[] {
    if (this.mv) return this.mv.chunks;
    if (this.uv) return getChunks(this.uv.state)?.chunks ?? [];
    return [];
  }

  chunkCount(): number {
    return this.chunks().length;
  }

  /**
   * Marks `snapshot` (the document as it was when saving started) as saved. Edits typed while
   * the save was in flight therefore stay dirty.
   */
  markSaved(side: "left" | "right", snapshot: Text) {
    if (side === "left") this.savedLeft = snapshot;
    else this.savedRight = snapshot;
    this.refreshDirty();
    this.emit(false);
  }

  private refreshDirty() {
    this.dirtyLeft = !this.leftDoc().eq(this.savedLeft);
    this.dirtyRight = !this.rightDoc().eq(this.savedRight);
  }

  private emit(layoutChanged: boolean) {
    if (layoutChanged) this.layoutVersion++;
    const v = this.lastFocused && this.views().includes(this.lastFocused) ? this.lastFocused : this.rightView();
    const head = v?.state.selection.main.head ?? 0;
    const line = v?.state.doc.lineAt(head);
    const count = this.chunkCount();
    if (this.current >= count) this.current = count - 1;
    this.opts.onChange({
      dirtyLeft: this.dirtyLeft,
      dirtyRight: this.dirtyRight,
      canUndo: v ? undoDepth(v.state) > 0 : false,
      canRedo: v ? redoDepth(v.state) > 0 : false,
      chunkCount: count,
      stats: this.computeStats(),
      current: this.current,
      line: line?.number ?? 1,
      col: line ? head - line.from + 1 : 1,
      layoutVersion: this.layoutVersion,
      rediffPending: this.stale,
    });
  }

  private computeStats(): DiffStats {
    const chunks = this.chunks();
    const { left, right } = this.getDocs();
    const cached = this.statsCache;
    if (
      cached &&
      cached.left === left &&
      cached.right === right &&
      cached.chunks === chunks &&
      cached.stale === this.stale &&
      cached.mode === this.mode
    ) {
      return cached.stats;
    }
    const cache = (stats: DiffStats) => {
      this.statsCache = { left, right, chunks, stale: this.stale, mode: this.mode, stats };
      return stats;
    };
    if (chunks.length === 0) return cache({ added: 0, deleted: 0, modified: 0 });
    let added = 0;
    let deleted = 0;
    let modified = 0;
    if (this.mv && !this.stale) {
      const { rows } = this.alignedRows(left, right, chunks);
      for (const [from, to, kind] of rows.left.lines) {
        if (kind === "modified") modified += to - from;
        else deleted += to - from;
      }
      for (const [from, to, kind] of rows.right.lines) {
        if (kind === "present") added += to - from;
      }
      return cache({ added, deleted, modified });
    }
    const countLines = (doc: Text, from: number, to: number, end: number) => {
      if (to <= from) return 0;
      const startLine = doc.lineAt(Math.min(from, doc.length)).number;
      const endLine = doc.lineAt(Math.min(end, doc.length)).number;
      return endLine - startLine + 1;
    };
    for (const c of chunks) {
      const la = countLines(left, c.fromA, c.toA, c.endA);
      const lb = countLines(right, c.fromB, c.toB, c.endB);
      if (this.uv) {
        deleted += la;
        added += lb;
      } else {
        const mod = Math.min(la, lb);
        modified += mod;
        deleted += la - mod;
        added += lb - mod;
      }
    }
    return cache({ added, deleted, modified });
  }

  // --- Appearance ---------------------------------------------------------------------------

  setAppearance(fontSize: number, dark: boolean, phrases: Record<string, string>) {
    this.opts = { ...this.opts, fontSize, dark, phrases };
    this.scheduleAlign();
    for (const v of this.views()) {
      v.dispatch({
        effects: [
          this.theme.reconfigure(editorTheme(fontSize, dark)),
          this.phrases.reconfigure(EditorState.phrases.of(phrases)),
        ],
      });
    }
  }

  private syntaxExtension(side: "a" | "b"): Extension {
    const support = side === "a" ? this.supportA : this.supportB;
    return this.opts.syntax !== false && !this.syntaxTooBig && support ? [support, syntaxHighlighting(syntaxStyle)] : [];
  }

  /** The language that is actually in effect for a pane (null = none: off, too big, or plain). */
  private effective(side: "a" | "b"): LanguageSupport | null {
    const support = side === "a" ? this.supportA : this.supportB;
    return this.opts.syntax !== false && !this.syntaxTooBig ? support : null;
  }

  /**
   * Pushes the effective languages into the views. A pane whose effective language did not change
   * is left alone; in particular the unified extension is rebuilt only when the right side changed
   * (the rebuild re-runs the chunk diff and re-collapses unchanged regions).
   */
  private applySyntax() {
    const a = this.effective("a");
    const b = this.effective("b");
    const changedA = a !== this.appliedA;
    const changedB = b !== this.appliedB;
    this.appliedA = a;
    this.appliedB = b;
    if (this.mv) {
      if (changedA) this.mv.a.dispatch({ effects: this.languageA.reconfigure(this.syntaxExtension("a")) });
      if (changedB) this.mv.b.dispatch({ effects: this.languageB.reconfigure(this.syntaxExtension("b")) });
    } else if (this.uv && this.override && changedB) {
      this.uv.dispatch({ effects: this.languageB.reconfigure(this.syntaxExtension("b")) });
      // The widgets of deleted lines are built once per chunk from the language of the state at
      // that moment, so they only pick up a language change when the unified extension (and its
      // chunk field) is rebuilt. Same approach as `setCollapse`.
      this.rebuildUnified({ margin: 3, minSize: this.opts.collapseMinLines });
    }
  }

  /** Drops and re-adds the unified extension with the current original document. */
  private rebuildUnified(collapse: { margin: number; minSize: number }) {
    const uv = this.uv!;
    const orig = getOriginalDoc(uv.state);
    this.building = true; // the original-doc field is absent between the two dispatches
    try {
      uv.dispatch({ effects: this.unified.reconfigure([]) });
      uv.dispatch({ effects: this.unified.reconfigure(this.unifiedExtension(orig, collapse)) });
    } finally {
      this.building = false;
    }
    this.emit(true);
  }

  /**
   * Sets the language of each pane (null = plain text). Survives rebuilds of the views. In the
   * unified view only `right` is used, which also colors the deleted lines.
   */
  setLanguages(left: LanguageSupport | null, right: LanguageSupport | null) {
    if (this.dead || (left === this.supportA && right === this.supportB)) return;
    this.supportA = left;
    this.supportB = right;
    this.applySyntax();
  }

  setSyntax(on: boolean) {
    if (on === (this.opts.syntax !== false)) return;
    this.opts = { ...this.opts, syntax: on };
    this.applySyntax();
  }

  /** True when the loaded documents are too big to highlight (the language stays set but unused). */
  get syntaxDisabledBySize(): boolean {
    return this.syntaxTooBig;
  }

  /** Shows spaces and tabs as faint marks (display only, the text is untouched). */
  setShowWhitespace(show: boolean) {
    if (show === !!this.opts.showWhitespace) return;
    this.opts = { ...this.opts, showWhitespace: show };
    for (const v of this.views()) v.dispatch({ effects: this.whitespace.reconfigure(show ? highlightWhitespace() : []) });
  }

  /** Controls whether split view missing-line gaps show a label, red box only, or transparent spacer. */
  setMissingLinesDisplay(display: MissingLinesDisplay) {
    if (display === (this.opts.missingLinesDisplay ?? "label")) return;
    this.opts = { ...this.opts, missingLinesDisplay: display };
    this.align();
  }

  setCollapse(minLines: number) {
    if (minLines === this.opts.collapseMinLines) return;
    this.opts = { ...this.opts, collapseMinLines: minLines };
    const collapse = { margin: 3, minSize: minLines };
    this.mv?.reconfigure({ collapseUnchanged: collapse });
    if (this.uv && this.override) {
      // The collapse state field keeps its old value across a reconfigure, so drop the whole
      // unified extension first and add it back with the current original document. Chunks are
      // rebuilt with the JS line diff; undo history of the view is untouched.
      this.rebuildUnified(collapse);
    }
  }

  /** Re-measures after the host element was hidden/resized. */
  remeasure() {
    for (const v of this.views()) v.requestMeasure();
    this.emit(true);
  }

  focus() {
    this.lastFocused?.focus();
  }

  // --- Navigation ---------------------------------------------------------------------------

  /** Moves to chunk `i` (0-based) and scrolls it to the middle. */
  goTo(i: number) {
    const chunks = this.chunks();
    const view = this.rightView();
    if (!view || chunks.length === 0) return;
    const idx = ((i % chunks.length) + chunks.length) % chunks.length;
    const pos = Math.min(chunks[idx].fromB, view.state.doc.length);
    this.current = idx;
    this.mv?.a.dispatch({ effects: selectDiff.of(idx) });
    view.dispatch({
      selection: { anchor: pos },
      effects: [selectDiff.of(idx), EditorView.scrollIntoView(pos, { y: "center" })],
    });
    this.emit(false);
  }

  next() {
    this.goTo(this.current < 0 ? this.chunkIndexAtCursor(1) : this.current + 1);
  }

  prev() {
    this.goTo(this.current < 0 ? this.chunkIndexAtCursor(-1) : this.current - 1);
  }

  /** First chunk after (dir 1) or before (dir -1) the cursor of the right editor. */
  private chunkIndexAtCursor(dir: 1 | -1): number {
    const view = this.rightView();
    const chunks = this.chunks();
    if (!view) return 0;
    const lineStart = view.state.doc.lineAt(view.state.selection.main.head).from;
    if (dir === 1) {
      const i = chunks.findIndex((c) => c.fromB > lineStart);
      return i < 0 ? 0 : i;
    }
    for (let i = chunks.length - 1; i >= 0; i--) if (chunks[i].fromB < lineStart) return i;
    return chunks.length - 1;
  }

  // --- Editing ------------------------------------------------------------------------------

  undo() {
    const v = this.lastFocused ?? this.rightView();
    if (v) {
      undo(v);
      v.focus();
    }
  }

  redo() {
    const v = this.lastFocused ?? this.rightView();
    if (v) {
      redo(v);
      v.focus();
    }
  }

  /** Copies one difference block. `ltr` = left onto right, `rtl` = right onto left. */
  copyChunk(i: number, dir: CopyDir) {
    if (this.stale) return void this.notifyStaleBlocked();
    const chunks = this.chunks();
    const c = chunks[i];
    if (!c) return;
    if (this.mv) {
      const [src, dst] = dir === "ltr" ? [this.mv.a, this.mv.b] : [this.mv.b, this.mv.a];
      this.lastFocused = dst;
      dst.dispatch({ changes: this.copySpec(c, src, dst, dir), userEvent: "revert" });
    } else if (this.uv) {
      const pos = Math.min(c.fromB, this.uv.state.doc.length);
      if (dir === "ltr") rejectChunk(this.uv, pos);
      else acceptChunk(this.uv, pos);
    }
  }

  private copyRows(side: LineSide, from: number, to: number, dir: CopyDir) {
    if (this.stale) return void this.notifyStaleBlocked();
    if (this.locked) return;
    const { left, right } = this.getDocs();
    const chunks = this.chunks();
    const { rows: { aligned } } = this.alignedRows(left, right, chunks);
    const specs = rowCopySpecs(aligned, left, right, side, from, to, dir);
    if (!specs.length) return;
    this.hideRowIndicator();
    if (this.mv) {
      const dst = dir === "ltr" ? this.mv.b : this.mv.a;
      dst.dispatch({ changes: specs, userEvent: "revert" });
      this.lastFocused = dst;
      dst.focus();
    } else if (this.uv) {
      if (dir === "ltr") {
        this.uv.dispatch({ changes: specs, userEvent: "revert" });
      } else {
        const changes = ChangeSet.of(specs, left.length);
        this.uv.dispatch({
          effects: updateOriginalDoc.of({ doc: changes.apply(left), changes }),
          userEvent: "accept",
        });
      }
    }
  }

  /** Copies the difference block the cursor/selection currently points at. */
  copyCurrent(dir: CopyDir) {
    const chunks = this.chunks();
    if (chunks.length === 0) return;
    const i = this.current >= 0 ? this.current : this.chunkIndexAtCursor(1);
    this.copyChunk(i, dir);
  }

  copyAll(dir: CopyDir) {
    if (this.stale) return void this.notifyStaleBlocked();
    if (this.mv) {
      const [src, dst] = dir === "ltr" ? [this.mv.a, this.mv.b] : [this.mv.b, this.mv.a];
      const specs: ChangeSpec[] = this.chunks().map((c) => this.copySpec(c, src, dst, dir));
      if (specs.length) {
        this.lastFocused = dst;
        dst.dispatch({ changes: specs, userEvent: "revert" });
      }
    } else if (this.uv) {
      const orig = getOriginalDoc(this.uv.state);
      const doc = this.uv.state.doc;
      if (dir === "ltr") {
        this.uv.dispatch({ changes: { from: 0, to: doc.length, insert: orig.toString() } });
      } else {
        const changes = ChangeSet.of({ from: 0, to: orig.length, insert: doc }, orig.length);
        this.uv.dispatch({ effects: updateOriginalDoc.of({ doc, changes }) });
      }
    }
  }

  private copySpec(c: Chunk, src: EditorView, dst: EditorView, dir: CopyDir): ChangeSpec {
    const [sf, st, df, dt] = dir === "ltr" ? [c.fromA, c.toA, c.fromB, c.toB] : [c.fromB, c.toB, c.fromA, c.toA];
    let insert = src.state.sliceDoc(sf, Math.max(sf, st - 1));
    if (sf !== st && dt <= dst.state.doc.length) insert += "\n";
    return { from: df, to: Math.min(dst.state.doc.length, dt), insert };
  }

  // --- Overview ruler -----------------------------------------------------------------------

  markers(): Marker[] {
    const view = this.rightView();
    if (!view) return [];
    const total = Math.max(1, view.contentHeight);
    const len = view.state.doc.length;
    return this.chunks().map((c) => {
      const first = view.lineBlockAt(Math.min(c.fromB, len));
      const last = c.toB > c.fromB ? view.lineBlockAt(Math.min(c.endB, len)) : first;
      return {
        top: first.top / total,
        height: Math.max((last.bottom - first.top) / total, 0),
        kind: this.mv ? splitChunkKind(this.mv.a.state, this.mv.b.state, c) : chunkKind(c),
      };
    });
  }
}
