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
