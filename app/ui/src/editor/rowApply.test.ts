// @vitest-environment jsdom
import { ChangeSet, Text } from "@codemirror/state";
import { expect, it } from "vitest";
import { CompareController } from "./compareController";
import { diffLinesWith, NO_DIFF_OPTIONS } from "./diffOptions";
import { rowCopySpecs, type LineSide, type RowCopyDir } from "./rowApply";
import { splitRows } from "./splitRows";

it.each([
  ["start\nfirst = old\nsecond = old\nend", "start\nfirst = new\nsecond = new\nend", "a", 2, 3, "ltr", "start\nfirst = new\nsecond = old\nend"],
  ["start\nfirst = old\nextra = one\nlast = old", "start\nfirst = new\nlast = new", "a", 1, 3, "ltr", "start\nfirst = old\nextra = one\nlast = new"],
  ["start\nfirst = old\nextra = one\nlast = old", "start\nfirst = new\nlast = new", "a", 1, 3, "rtl", "start\nfirst = new\nlast = old"],
  ["common", "common\nnew", "b", 1, 2, "ltr", "common"],
  ["common", "common\nnew", "b", 1, 2, "rtl", "common\nnew"],
  ["common", "common\n", "b", 1, 2, "rtl", "common\n"],
  ["", "first\nsecond", "b", 1, 2, "rtl", "second"],
  ["", "first\nsecond", "b", 0, 1, "ltr", "second"],
  ["base\nfooter", "first\nbase\nfooter", "b", 0, 1, "rtl", "first\nbase\nfooter"],
] satisfies Array<[string, string, LineSide, number, number, RowCopyDir, string]>)(
  "applies rows from %j and %j on %s [%i, %i) in direction %s",
  (oldText, newText, side, from, to, dir, expected) => {
    const left = Text.of(oldText.split("\n"));
    const right = Text.of(newText.split("\n"));
    const hunks = diffLinesWith(oldText, newText, NO_DIFF_OPTIONS);
    const { aligned } = splitRows(left, right, hunks, NO_DIFF_OPTIONS);
    const target = dir === "ltr" ? right : left;
    const specs = rowCopySpecs(aligned, left, right, side, from, to, dir);
    expect(ChangeSet.of(specs, target.length).apply(target).toString()).toBe(expected);
  },
);

it.each(["split", "unified"] as const)("applies one changed row using the %s controls and can undo it", (mode) => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  const left = "start\nfirst = old\nsecond = old\nend";
  const right = "start\nfirst = new\nsecond = new\nend";
  try {
    ctrl.build(mode, left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    if (mode === "split") {
      const leftRows = parent.querySelectorAll(".cm-merge-a .nr-modified-line");
      leftRows[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const buttons = parent.querySelectorAll<HTMLButtonElement>(".nr-row-ctl button");
      expect(buttons).toHaveLength(1);
      expect(buttons[0].dataset.dir).toBe("ltr");
      expect(buttons[0].parentElement?.hidden).toBe(false);
      buttons[0].click();
      expect(ctrl.getDocs().right.toString()).toBe("start\nfirst = new\nsecond = old\nend");
      expect(buttons[0].parentElement?.hidden).toBe(true);
    } else {
      const rows = parent.querySelectorAll(".cm-deletedChunk .cm-deletedLine");
      rows[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, cancelable: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      rows[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      document.querySelector<HTMLButtonElement>(".nr-unified-menu button")!.click();
      expect(ctrl.getDocs().right.toString()).toBe("start\nfirst = new\nsecond = old\nend");
    }
    ctrl.undo();
    expect(ctrl.getDocs().left.toString()).toBe(left);
    expect(ctrl.getDocs().right.toString()).toBe(right);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("applies one changed row from the right pane to the left in split mode", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  const left = "start\nfirst = old\nsecond = old\nend";
  const right = "start\nfirst = new\nsecond = new\nend";
  try {
    ctrl.build("split", left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    const rightRows = parent.querySelectorAll(".cm-merge-b .nr-modified-line");
    rightRows[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const buttons = parent.querySelectorAll<HTMLButtonElement>(".nr-row-ctl button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].dataset.dir).toBe("rtl");
    expect(buttons[0].parentElement?.hidden).toBe(false);
    buttons[0].click();
    expect(ctrl.getDocs().left.toString()).toBe("start\nfirst = old\nsecond = new\nend");
    expect(buttons[0].parentElement?.hidden).toBe(true);
    ctrl.undo();
    expect(ctrl.getDocs().left.toString()).toBe(left);
    expect(ctrl.getDocs().right.toString()).toBe(right);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});
