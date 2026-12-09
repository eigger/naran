import { describe, expect, it } from "vitest";
import { findDifferenceRow, FOLDER_DIFFERENCES, FolderModel } from "./model";
import type { EntryStatus, FolderEntry } from "../ipc/types";

const side = { kind: "file" as const, size: 1, modifiedMs: 0 };
const dirSide = { kind: "dir" as const, size: 0, modifiedMs: 0 };
const file = (path: string, status: EntryStatus): FolderEntry => ({
  path, name: path.split("/").pop()!, status, error: null, left: side, right: side,
});
const dir = (path: string): FolderEntry => ({
  path, name: path.split("/").pop()!, status: "pending", error: null, left: dirSide, right: dirSide,
});
const none = { statuses: new Set<EntryStatus>(), query: "", collapsed: new Set<string>() };

function sample() {
  const m = new FolderModel();
  m.applyEntries([dir("b"), file("b/z.txt", "same"), file("b/a.txt", "different"), dir("c"), file("c/x.txt", "same"), file("a.txt", "same")]);
  return m;
}

describe("FolderModel", () => {
  it("keeps the right-side path and attaches right-only files below a paired folder", () => {
    const model = new FolderModel();
    model.applyEntries([{ ...dir("Docs"), rightPath: "docs" }]);
    model.applyEntries([
      { ...file("Docs/Readme.TXT", "different"), rightPath: "docs/readme.txt" },
      { ...file("docs/extra.txt", "rightOnly"), left: null },
    ]);
    expect(model.nodes.get("Docs/Readme.TXT")?.rightPath).toBe("docs/readme.txt");
    expect(model.nodes.get("Docs")?.children).toEqual(["Docs/Readme.TXT", "docs/extra.txt"]);
  });

  it("orders folders first, then names, children below parents", () => {
    expect(sample().flatten(none).map((r) => r.node.path)).toEqual(["b", "b/a.txt", "b/z.txt", "c", "c/x.txt", "a.txt"]);
  });

  it("hides collapsed children", () => {
    const rows = sample().flatten({ ...none, collapsed: new Set(["b"]) });
    expect(rows.map((r) => r.node.path)).toEqual(["b", "c", "c/x.txt", "a.txt"]);
    expect(rows[0].expanded).toBe(false);
  });

  it("combines selected statuses and keeps parent folders of matching files", () => {
    const m = sample();
    m.applyEntries([file("c/new.txt", "rightOnly"), file("left.txt", "leftOnly")]);
    const options = { ...none, statuses: new Set<EntryStatus>(["different", "rightOnly"]) };
    expect(m.flatten(options).map((r) => r.node.path)).toEqual(["b", "b/a.txt", "c", "c/new.txt"]);
    expect(m.flatten({ ...options, query: "new" }).map((r) => r.node.path)).toEqual(["c", "c/new.txt"]);
  });

  it("hides unrelated aggregate folders under status filters and keeps direct directory differences", () => {
    const m = sample();
    m.applyEntries([
      { ...dir("empty"), status: "leftOnly", right: null },
      dir("nested"),
      dir("nested/sub"),
      file("nested/sub/left.txt", "leftOnly"),
      dir("unchecked"),
      file("unchecked/file.txt", "pending"),
    ]);
    m.applyUpdates(["b", "nested", "nested/sub"].map((path) => ({ path, status: "different", error: null })));
    expect(m.flatten({ ...none, statuses: new Set<EntryStatus>(["different"]) }).map((r) => r.node.path))
      .toEqual(["b", "b/a.txt"]);
    expect(m.flatten({ ...none, statuses: FOLDER_DIFFERENCES }).map((r) => r.node.path))
      .toEqual(["b", "b/a.txt", "empty", "nested", "nested/sub", "nested/sub/left.txt"]);
  });

  it("lists files by relative path with active filters and ignores collapsed directories", () => {
    const m = sample();
    m.applyEntries([
      dir("empty"),
      { ...file("b/mismatch", "typeMismatch"), left: dirSide },
      { ...file("c/mismatch", "typeMismatch"), right: dirSide },
    ]);
    const options = { ...none, statuses: FOLDER_DIFFERENCES, collapsed: new Set(["b", "c"]) };
    m.flatten(options);
    const rows = m.flatten({ ...options, filesOnly: true });
    expect(rows.map((r) => r.node.path)).toEqual(["b/a.txt", "b/mismatch", "c/mismatch"]);
    expect(rows.every((r) => !r.isDir)).toBe(true);
    expect(m.flatten({ ...options, filesOnly: true, query: "c/" }).map((r) => r.node.path))
      .toEqual(["c/mismatch"]);
  });

  it("navigates visible differences in both directions and wraps", () => {
    const m = sample();
    m.applyUpdates([{ path: "b", status: "different", error: null }]);
    m.applyEntries([file("new.txt", "rightOnly")]);
    const rows = m.flatten(none);
    expect(rows[findDifferenceRow(rows, null, 1)].node.path).toBe("b/a.txt");
    expect(rows[findDifferenceRow(rows, "b/a.txt", -1)].node.path).toBe("new.txt");
    expect(rows[findDifferenceRow(rows, "new.txt", 1)].node.path).toBe("b/a.txt");
    expect(findDifferenceRow(m.flatten({ ...none, statuses: new Set(["same"]) }), "new.txt", 1)).toBe(-1);
  });

  it("counts changed descendants per folder", () => {
    expect(sample().flatten(none)[0].changed).toBe(1);
  });

  it("name query shows matches with their ancestors", () => {
    expect(sample().flatten({ ...none, query: "x.t" }).map((r) => r.node.path)).toEqual(["c", "c/x.txt"]);
  });

  it("re-reads after updates (memo invalidated)", () => {
    const m = sample();
    const before = m.flatten(none);
    m.applyEntries([file("d.txt", "leftOnly")]);
    expect(m.flatten(none)).not.toBe(before);
    expect(m.flatten(none).some((r) => r.node.path === "d.txt")).toBe(true);
  });
});
