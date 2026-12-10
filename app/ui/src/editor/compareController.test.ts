// @vitest-environment jsdom
import { expect, it } from "vitest";
import { CompareController, type CompareSnapshot } from "./compareController";
import { diffLinesWith, NO_DIFF_OPTIONS } from "./diffOptions";

it.each(["split", "unified"] as const)("tracks canUndo and canRedo in %s mode across edits, undo, redo, and rebuild", (mode) => {
  const parent = document.body.appendChild(document.createElement("div"));
  const snapshots: CompareSnapshot[] = [];
  const ctrl = new CompareController(parent, {
    fontSize: 13,
    collapseMinLines: 8,
    dark: false,
    phrases: {},
    onChange: (snap) => snapshots.push(snap),
  });
  try {
    const left = "one\ntwo\nthree";
    const right = "one\nTWO\nthree";
    const hunks = diffLinesWith(left, right, NO_DIFF_OPTIONS);
    ctrl.build(mode, left, right, hunks, true);
    expect(snapshots.at(-1)).toMatchObject({ canUndo: false, canRedo: false });

    ctrl.copyChunk(0, "ltr");
    expect(snapshots.at(-1)).toMatchObject({ canUndo: true, canRedo: false });

    ctrl.undo();
    expect(snapshots.at(-1)).toMatchObject({ canUndo: false, canRedo: true });

    ctrl.redo();
    expect(snapshots.at(-1)).toMatchObject({ canUndo: true, canRedo: false });

    // Rebuilding drops undo history and resets the flags.
    ctrl.build(mode, left, right, hunks, true);
    expect(snapshots.at(-1)).toMatchObject({ canUndo: false, canRedo: false });

    // Copying right-to-left tracks history on the left pane (or unified original doc) even when right had initial focus.
    ctrl.copyChunk(0, "rtl");
    expect(snapshots.at(-1)).toMatchObject({ canUndo: true, canRedo: false });
    ctrl.undo();
    expect(ctrl.getDocs().left.toString()).toBe(left);
    expect(snapshots.at(-1)).toMatchObject({ canUndo: false, canRedo: true });
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("tracks canUndo after copyAll to the left pane in split mode", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const snapshots: CompareSnapshot[] = [];
  const ctrl = new CompareController(parent, {
    fontSize: 13,
    collapseMinLines: 8,
    dark: false,
    phrases: {},
    onChange: (snap) => snapshots.push(snap),
  });
  try {
    const left = "one\ntwo\nthree";
    const right = "one\nTWO\nthree";
    ctrl.build("split", left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    ctrl.copyAll("rtl");
    expect(ctrl.getDocs().left.toString()).toBe(right);
    expect(snapshots.at(-1)).toMatchObject({ canUndo: true, canRedo: false });
    ctrl.undo();
    expect(ctrl.getDocs().left.toString()).toBe(left);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("renders distinct SVG icons and labels for split chunk and row gutter controls", async () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, {
    fontSize: 13,
    collapseMinLines: 8,
    dark: false,
    phrases: {
      "Apply block to the right": "블록 전체를 오른쪽에 적용",
      "Apply block to the left": "블록 전체를 왼쪽에 적용",
      "Apply this line to the right": "이 줄을 오른쪽에 적용",
      "Apply this line to the left": "이 줄을 왼쪽에 적용",
    },
    onChange: () => {},
  });
  try {
    const left = "start\nfirst = old\nsecond = old\nend";
    const right = "start\nfirst = new\nsecond = new\nend";
    ctrl.build("split", left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const chunkButtons = parent.querySelectorAll<HTMLButtonElement>(".nr-chunk-ctl button");
    expect(chunkButtons).toHaveLength(2);
    expect(chunkButtons[0].getAttribute("aria-label")).toBe("블록 전체를 오른쪽에 적용");
    expect(chunkButtons[1].getAttribute("aria-label")).toBe("블록 전체를 왼쪽에 적용");
    expect(chunkButtons[0].querySelectorAll("svg path").length).toBe(2);

    const leftRowLine = parent.querySelector(".cm-merge-a .nr-modified-line")!;
    const rightRowLine = parent.querySelector(".cm-merge-b .nr-modified-line")!;
    const editors = parent.querySelector<HTMLElement>(".cm-mergeViewEditors")!;
    const revertGutter = parent.querySelector<HTMLElement>(".cm-merge-revert")!;
    const origEditorsRect = editors.getBoundingClientRect;
    const origGutterRect = revertGutter.getBoundingClientRect;
    editors.getBoundingClientRect = () => new DOMRect(100, 40, 800, 300);
    revertGutter.getBoundingClientRect = () => new DOMRect(450, 40, 90, 300);
    try {
      leftRowLine.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const leftClickButtons = parent.querySelectorAll<HTMLButtonElement>(".nr-row-ctl button");
      expect(leftClickButtons).toHaveLength(1);
      expect(leftClickButtons[0].dataset.dir).toBe("ltr");
      expect(leftClickButtons[0].getAttribute("aria-label")).toBe("이 줄을 오른쪽에 적용");
      expect(leftClickButtons[0].querySelectorAll("svg path").length).toBe(2);
      const ltrIconHtml = leftClickButtons[0].innerHTML;
      expect(chunkButtons[0].innerHTML).not.toBe(ltrIconHtml);
      expect(parent.querySelector<HTMLElement>(".nr-row-ctl")!.style.left).toBe("395px");

      rightRowLine.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const rightClickButtons = parent.querySelectorAll<HTMLButtonElement>(".nr-row-ctl button");
      expect(rightClickButtons).toHaveLength(1);
      expect(rightClickButtons[0].dataset.dir).toBe("rtl");
      expect(rightClickButtons[0].getAttribute("aria-label")).toBe("이 줄을 왼쪽에 적용");
      expect(rightClickButtons[0].querySelectorAll("svg path").length).toBe(2);
      expect(rightClickButtons[0].innerHTML).not.toBe(ltrIconHtml);
      expect(chunkButtons[1].innerHTML).not.toBe(rightClickButtons[0].innerHTML);
    } finally {
      editors.getBoundingClientRect = origEditorsRect;
      revertGutter.getBoundingClientRect = origGutterRect;
    }
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("computes added, deleted, and modified line stats in split and unified modes", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const snapshots: CompareSnapshot[] = [];
  const ctrl = new CompareController(parent, {
    fontSize: 13,
    collapseMinLines: 8,
    dark: false,
    phrases: {},
    onChange: (snap) => snapshots.push(snap),
  });
  try {
    const left = "start\nlegacy = on\ntimeout = 3000\nend";
    const right = "start\naudit = off\nretry = 3\ntimeout = 6000\nend";
    const hunks = diffLinesWith(left, right, NO_DIFF_OPTIONS);

    ctrl.build("split", left, right, hunks, true);
    expect(snapshots.at(-1)?.stats).toEqual({ added: 2, deleted: 1, modified: 1 });

    ctrl.build("unified", left, right, hunks, true);
    expect(snapshots.at(-1)?.stats).toEqual({ added: 3, deleted: 2, modified: 0 });

    ctrl.build("split", "same\nline", "same\nline", [], true);
    expect(snapshots.at(-1)?.stats).toEqual({ added: 0, deleted: 0, modified: 0 });

    // Empty document and EOF lines without trailing newline.
    const emptyLeft = "";
    const twoLines = "alpha\nbeta";
    ctrl.build("split", emptyLeft, twoLines, diffLinesWith(emptyLeft, twoLines, NO_DIFF_OPTIONS), true);
    expect(snapshots.at(-1)?.stats).toEqual({ added: 2, deleted: 0, modified: 0 });

    const eofA = "a\nb";
    const eofB = "a\nc";
    ctrl.build("unified", eofA, eofB, diffLinesWith(eofA, eofB, NO_DIFF_OPTIONS), true);
    expect(snapshots.at(-1)?.stats).toEqual({ added: 1, deleted: 1, modified: 0 });

    // Copying and undoing updates stats dynamically.
    ctrl.copyChunk(0, "ltr");
    expect(snapshots.at(-1)?.stats).toEqual({ added: 0, deleted: 0, modified: 0 });
    ctrl.undo();
    expect(snapshots.at(-1)?.stats).toEqual({ added: 1, deleted: 1, modified: 0 });
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});
