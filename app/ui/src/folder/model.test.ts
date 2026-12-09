import { describe, expect, it } from "vitest";
import { findDifferenceRow, FolderModel } from "./model";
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
