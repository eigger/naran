import { getChunks, getOriginalDoc } from "@codemirror/merge";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { LineSide, RowCopyDir } from "./rowApply";

type Row = { side: LineSide; line: number; element: HTMLElement };
type Selection = { side: LineSide; from: number; to: number };
export interface UnifiedRowsOptions {
  apply: (side: LineSide, from: number, to: number, direction: RowCopyDir) => void;
  canApply?: () => boolean;
}

export function unifiedRows(options: UnifiedRowsOptions) {
  return ViewPlugin.fromClass(class {
    private anchor: Row | null = null;
    private selection: Selection | null = null;
    private menu: HTMLElement | null = null;
    private readonly document: Document;
    private frame = 0;

    private down = (e: MouseEvent) => {
      this.closeMenu();
      if (e.button !== 0) return;
      this.clear();
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const rows = this.rows();
      const row = this.rowAt(e.target, rows);
      if (!row || row.line < 0) return;
      if (options.canApply?.() === false) return;
      e.preventDefault();
      e.stopPropagation();
      this.view.focus();
      if (row.side === "b") {
        const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos !== null) this.view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
      }
      this.anchor = row;
      this.selection = { side: row.side, from: row.line, to: row.line + 1 };
      this.paint(rows);
    };
    private move = (e: MouseEvent) => {
      const anchor = this.anchor;
      if (!anchor) return;
      const rows = this.rows();
      const target = this.rowAt(this.document.elementFromPoint?.(e.clientX, e.clientY) ?? e.target, rows);
      if (!target) return;
      const start = rows.findIndex(r => r.side === anchor.side && r.line === anchor.line);
      const end = rows.indexOf(target);
      if (start < 0 || end < 0) return;
      const step = end >= start ? 1 : -1;
      let last = rows[start];
      for (let i = start + step; step > 0 ? i <= end : i >= end; i += step) {
        const row = rows[i];
        if (row.line < 0 || row.side !== last.side || row.line !== last.line + step) break;
        last = row;
      }
      const from = Math.min(anchor.line, last.line);
      const to = Math.max(anchor.line, last.line) + 1;
      if (this.selection?.from !== from || this.selection.to !== to) {
        this.selection = { side: anchor.side, from, to };
        this.paint(rows);
      }
    };
    private up = () => { this.anchor = null; };
    private context = (e: MouseEvent) => {
      const selection = this.selection;
      if (!selection) return;
      const row = this.rowAt(e.target, this.rows());
      if (!row || row.side !== selection.side || row.line < selection.from || row.line >= selection.to) return;
      e.preventDefault();
      this.closeMenu();
      const menu = this.document.createElement("div");
      menu.className = "nr-unified-menu";
      const dir = selection.side === "a" ? "ltr" : "rtl";
      const button = this.document.createElement("button");
      button.type = "button";
      const phrase = dir === "ltr" ? "Apply selected lines to the right ($)" : "Apply selected lines to the left ($)";
      button.textContent = this.view.state.phrase(phrase, selection.to - selection.from);
      button.disabled = options.canApply?.() === false;
      button.addEventListener("click", () => {
        this.closeMenu();
        if (options.canApply?.() !== false) options.apply(selection.side, selection.from, selection.to, dir);
        this.clear();
        this.view.focus();
      });
      menu.appendChild(button);
      this.document.body.appendChild(menu);
      const { clientWidth, clientHeight } = this.document.documentElement;
      menu.style.left = `${Math.max(0, Math.min(e.clientX, clientWidth - menu.offsetWidth))}px`;
      menu.style.top = `${Math.max(0, Math.min(e.clientY, clientHeight - menu.offsetHeight))}px`;
      this.menu = menu;
      if (!button.disabled) button.focus();
      this.schedulePaint();
    };
    private outside = (e: MouseEvent) => { if (this.menu && !this.menu.contains(e.target as Node)) this.closeMenu(); };
    private escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !this.menu) return;
      this.closeMenu();
      this.view.focus();
    };

    constructor(private view: EditorView) {
      this.document = view.dom.ownerDocument;
      // Intercept changed rows before CodeMirror starts its character selection.
      view.dom.addEventListener("mousedown", this.down, true);
      view.dom.addEventListener("contextmenu", this.context);
      this.document.addEventListener("mousemove", this.move);
      this.document.addEventListener("mouseup", this.up);
      this.document.addEventListener("mousedown", this.outside);
      this.document.addEventListener("keydown", this.escape);
      this.document.defaultView?.addEventListener("blur", this.up);
    }

    private rows(): Row[] {
      const rows: Row[] = [];
      const chunks = getChunks(this.view.state)?.chunks ?? [];
      const original = getOriginalDoc(this.view.state);
      for (const element of this.view.contentDOM.querySelectorAll<HTMLElement>(".cm-line, .cm-deletedChunk, .cm-content > .cm-collapsedLines")) {
        if (element.classList.contains("cm-deletedChunk")) {
          const pos = this.view.posAtDOM(element);
          // Deleted widgets are rendered at the beginning of their right-side chunk.
          let lo = 0, hi = chunks.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (chunks[mid].fromB < pos) lo = mid + 1;
            else hi = mid;
          }
          const chunk = chunks[lo];
          if (!chunk || chunk.fromB !== pos || chunk.fromA === chunk.toA) continue;
          let line = original.lineAt(chunk.fromA).number - 1;
          const rendered = element.querySelectorAll<HTMLElement>(".cm-deletedLine, .cm-collapsedLines");
          const hidden = original.lineAt(chunk.endA).number - line - (rendered.length - 1);
          for (const row of rendered) {
            if (row.classList.contains("cm-collapsedLines")) {
              rows.push({ side: "a", line: -1, element: row });
              line += hidden;
            } else {
              rows.push({ side: "a", line: line++, element: row });
            }
          }
        } else if (element.classList.contains("cm-changedLine")) {
          rows.push({ side: "b", line: this.view.state.doc.lineAt(this.view.posAtDOM(element)).number - 1, element });
        } else rows.push({ side: "b", line: -1, element });
      }
      return rows;
    }
    private rowAt(target: EventTarget | null, rows: readonly Row[]): Row | null {
      if (!(target instanceof Node)) return null;
      return rows.find(row => row.element.contains(target)) ?? null;
    }
    private paint(rows?: readonly Row[]) {
      this.view.contentDOM.querySelectorAll(".nr-unified-selected").forEach(el => el.classList.remove("nr-unified-selected"));
      const selection = this.selection;
      if (!selection) return;
      for (const row of rows ?? this.rows()) {
        if (row.side === selection.side && row.line >= selection.from && row.line < selection.to) {
          row.element.classList.add("nr-unified-selected");
        }
      }
    }
    private clear() {
      this.selection = null;
      this.anchor = null;
      this.paint();
    }
    private closeMenu() { this.menu?.remove(); this.menu = null; }
    private schedulePaint() {
      if (this.frame || !this.selection) return;
      this.frame = this.document.defaultView?.requestAnimationFrame(() => {
        this.frame = 0;
        this.paint();
      }) ?? 0;
    }
    update(update: ViewUpdate) {
      if (update.docChanged || getChunks(update.startState)?.chunks !== getChunks(update.state)?.chunks) {
        this.closeMenu();
        this.clear();
      } else if (update.focusChanged || update.selectionSet || update.viewportChanged || update.geometryChanged) {
        this.schedulePaint();
      }
    }
    destroy() {
      this.closeMenu();
      this.document.defaultView?.cancelAnimationFrame(this.frame);
      this.view.dom.removeEventListener("mousedown", this.down, true);
      this.view.dom.removeEventListener("contextmenu", this.context);
      this.document.removeEventListener("mousemove", this.move);
      this.document.removeEventListener("mouseup", this.up);
      this.document.removeEventListener("mousedown", this.outside);
      this.document.removeEventListener("keydown", this.escape);
      this.document.defaultView?.removeEventListener("blur", this.up);
    }
  });
}
