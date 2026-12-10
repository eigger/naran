// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { unifiedMergeView } from "@codemirror/merge";
import { unifiedRows } from "./unifiedRows";

describe("unified changed rows", () => {
  it("offers only copying selected red lines to the right", () => {
    const apply = vi.fn();
    const view = new EditorView({ doc: "head\nnew one\nnew two\ntail", extensions: [unifiedMergeView({ original: "head\nold one\nold two\ntail", mergeControls: false }), unifiedRows({ apply })], parent: document.body });
    const lines = view.dom.querySelectorAll<HTMLElement>(".cm-deletedChunk .cm-deletedLine");
    expect(lines).toHaveLength(2);
    lines[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    lines[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(document.querySelector(".nr-unified-menu")).toBeNull();
    lines[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const buttons = document.querySelectorAll<HTMLButtonElement>(".nr-unified-menu button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Apply selected lines to the right (1)");
    buttons[0].click();
    expect(apply).toHaveBeenCalledWith("a", 2, 3, "ltr");
    view.destroy();
  });
});

it("limits a drag to consecutive rows of the same color", () => {
  const apply = vi.fn();
  const view = new EditorView({ doc: "head\nnew one\nnew two\ntail", extensions: [unifiedMergeView({ original: "head\nold one\nold two\ntail", mergeControls: false }), unifiedRows({ apply })], parent: document.body });
  const deleted = view.dom.querySelectorAll<HTMLElement>(".cm-deletedChunk .cm-deletedLine");
  const inserted = view.dom.querySelectorAll<HTMLElement>(".cm-line.cm-changedLine");
  expect(inserted).toHaveLength(2);
  deleted[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  inserted[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(Array.from(view.dom.querySelectorAll(".nr-unified-selected"))).toEqual(Array.from(deleted));
  deleted[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  document.querySelector<HTMLButtonElement>(".nr-unified-menu button")!.click();
  expect(apply).toHaveBeenCalledWith("a", 1, 3, "ltr");
  view.destroy();
});

it("keeps a green drag inside its run and preserves the highlight when opening the menu", async () => {
  const apply = vi.fn();
  const view = new EditorView({
    doc: "head\nadded a\nadded b\ncommon a\ncommon b\nadded later\ntail",
    extensions: [
      unifiedMergeView({ original: "head\ncommon a\ncommon b\ntail", mergeControls: false }),
      unifiedRows({ apply }),
    ],
    parent: document.body,
  });
  const posAtCoords = vi.spyOn(view, "posAtCoords").mockReturnValue(5);
  try {
    const lines = view.dom.querySelectorAll(".cm-line.cm-changedLine");
    expect(lines).toHaveLength(3);
    lines[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, cancelable: true }));
    lines[2].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(Array.from(view.dom.querySelectorAll(".nr-unified-selected"))).toEqual([lines[0], lines[1]]);
    lines[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    // A WebView redraw when the menu takes focus can replace the changed rows' classes.
    lines[0].classList.remove("nr-unified-selected");
    lines[1].classList.remove("nr-unified-selected");
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(Array.from(view.dom.querySelectorAll(".nr-unified-selected"))).toEqual([lines[0], lines[1]]);
    const buttons = document.querySelectorAll<HTMLButtonElement>(".nr-unified-menu button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Apply selected lines to the left (2)");
    buttons[0].click();
    expect(apply).toHaveBeenCalledWith("b", 1, 3, "rtl");
  } finally {
    posAtCoords.mockRestore();
    view.destroy();
  }
});
