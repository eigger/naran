import { describe, expect, it } from "vitest";
import { FolderModel } from "./model";
import type { EntryStatus, FolderEntry } from "../ipc/types";

const side = { kind: "file" as const, size: 1, modifiedMs: 0 };
const dirSide = { kind: "dir" as const, size: 0, modifiedMs: 0 };
const file = (path: string, status: EntryStatus): FolderEntry => ({
  path, name: path.split("/").pop()!, status, error: null, left: side, right: side,
});
const dir = (path: string): FolderEntry => ({
  path, name: path.split("/").pop()!, status: "pending", error: null, left: dirSide, right: dirSide,
});
const none = { diffOnly: false, query: "", collapsed: new Set<string>() };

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

  it("diffOnly keeps folders that contain differences", () => {
    const m = sample();
    m.applyUpdates([{ path: "b", status: "different", error: null }, { path: "c", status: "same", error: null }]);
    expect(m.flatten({ ...none, diffOnly: true }).map((r) => r.node.path)).toEqual(["b", "b/a.txt"]);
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
