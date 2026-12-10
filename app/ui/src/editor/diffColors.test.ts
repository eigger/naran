// @vitest-environment jsdom
import { expect, it } from "vitest";
import { CompareController } from "./compareController";
import { diffLinesWith, NO_DIFF_OPTIONS } from "./diffOptions";

const left = "start\nleft only\na\nb\nconfig version left\nc\nd\nend";
const right = "start\na\nb\nconfig version right\nc\nd\nright only\nend";

it.each(["split", "unified"] as const)("renders the expected difference markers in %s view", async (mode) => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  const texts = (selector: string) => Array.from(parent.querySelectorAll(selector), element => element.textContent);

  try {
    ctrl.build(mode, left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    expect(ctrl.markers().map(marker => marker.kind)).toEqual(["leftOnly", "modified", "rightOnly"]);

    if (mode === "split") {
      expect(texts(".cm-merge-a .nr-modified-line")).toEqual(["config version left"]);
      expect(texts(".cm-merge-b .nr-modified-line")).toEqual(["config version right"]);
      expect(texts(".cm-merge-a .nr-missing-lines")).toEqual(["No content on the left"]);
      expect(texts(".cm-merge-b .nr-missing-lines")).toEqual(["No content on the right"]);
    } else {
      expect(texts(".cm-deletedChunk .cm-deletedLine")).toEqual(["left only", "config version left"]);
      expect(texts(".cm-changedLine")).toEqual(["config version right", "right only"]);
      expect(texts(".nr-missing-lines, .nr-modified-line")).toEqual([]);
    }

    const current = () => Array.from(parent.querySelectorAll(".nr-diff-gutter .nr-current-diff"));
    const paneCount = mode === "split" ? 2 : 1;
    ctrl.goTo(0);
    expect(parent.querySelector(".cm-activeLine, .cm-activeLineGutter")).toBeNull();
    expect(current()).toHaveLength(paneCount);
    const first = current().map(marker => Array.from(marker.parentElement!.children).indexOf(marker));
    ctrl.next();
    expect(current()).toHaveLength(paneCount);
    expect(current().map(marker => Array.from(marker.parentElement!.children).indexOf(marker))).not.toEqual(first);
    ctrl.prev();
    expect(current().map(marker => Array.from(marker.parentElement!.children).indexOf(marker))).toEqual(first);

    ctrl.copyAll("ltr");
    await Promise.resolve();
    expect(texts(".nr-missing-lines, .nr-modified-line")).toEqual([]);
    expect(current()).toHaveLength(0);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it.each([
  { left: "common", right: "common\nnew", added: "b", missing: "a", kind: "rightOnly" },
  { left: "common\nnew", right: "common", added: "a", missing: "b", kind: "leftOnly" },
  { left: "", right: "new", added: "b", missing: "a", kind: "rightOnly" },
])("colors an end-of-file difference on side $added without marking common text", ({ left, right, added, missing, kind }) => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  try {
    ctrl.build("split", left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    expect(parent.querySelector(".nr-modified-line")).toBeNull();
    expect(parent.querySelector(`.cm-merge-${added} .nr-present-line`)?.textContent).toBe("new");
    expect(parent.querySelector(`.cm-merge-${missing} .nr-missing-lines`)).not.toBeNull();
    expect(ctrl.markers().map(marker => marker.kind)).toEqual([kind]);
    ctrl.goTo(0);
    expect(parent.querySelectorAll(".nr-current-diff")).toHaveLength(2);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("highlights a matching property as modified and nearby new entries as present", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  const left = "start\nlegacy = on\ntimeout = 3000\nend";
  const right = "start\naudit = off\nretry = 3\ntimeout = 6000\nend";
  try {
    ctrl.build("split", left, right, diffLinesWith(left, right, NO_DIFF_OPTIONS), true);
    const texts = (selector: string) => Array.from(parent.querySelectorAll(selector), line => line.textContent);
    expect(texts(".nr-modified-line")).toEqual(["timeout = 3000", "timeout = 6000"]);
    expect(texts(".nr-present-line")).toEqual(["legacy = on", "audit = off", "retry = 3"]);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});

it("supports hiding the missing-lines label or box while preserving alignment and current-diff markers", () => {
  const parent = document.body.appendChild(document.createElement("div"));
  const ctrl = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
  try {
    ctrl.build("split", "start\nleft only\nend", "start\nend", diffLinesWith("start\nleft only\nend", "start\nend", NO_DIFF_OPTIONS), true);
    ctrl.goTo(0);

    const gap = () => parent.querySelector<HTMLElement>(".cm-merge-b .nr-missing-lines");
    expect(gap()?.textContent).toBe("No content on the right");
    expect(gap()?.classList.contains("nr-missing-none")).toBe(false);
    expect(parent.querySelectorAll(".nr-diff-gutter .nr-current-diff")).toHaveLength(2);

    ctrl.setMissingLinesDisplay("box");
    expect(gap()?.textContent).toBe("");
    expect(gap()?.classList.contains("nr-missing-none")).toBe(false);
    expect(parent.querySelectorAll(".nr-diff-gutter .nr-current-diff")).toHaveLength(2);

    ctrl.setMissingLinesDisplay("none");
    expect(gap()?.textContent).toBe("");
    expect(gap()?.classList.contains("nr-missing-none")).toBe(true);
    expect(parent.querySelectorAll(".nr-diff-gutter .nr-current-diff")).toHaveLength(2);
  } finally {
    ctrl.destroy();
    parent.remove();
  }
});
