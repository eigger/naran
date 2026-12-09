import { beforeEach, describe, expect, it } from "vitest";
import { FolderModel } from "./model";
import { dispatchFolderEvent, registerJob, resetRegistry, unregisterJob } from "./registry";

const entry = (path: string) => ({ path, name: path, status: "same" as const, error: null, left: null, right: null });
const summary = (cancelled = false) => ({
  total: 0, same: 0, different: 0, leftOnly: 0, rightOnly: 0, typeMismatch: 0, error: 0, cancelled,
});

beforeEach(resetRegistry);

describe("folder event registry", () => {
  it("replays events that arrived before the job id was known", () => {
    const m = new FolderModel();
    dispatchFolderEvent({ jobId: 7, type: "entries", entries: [entry("a.txt")] });
    registerJob(7, m);
    expect(m.nodes.has("a.txt")).toBe(true);
    dispatchFolderEvent({ jobId: 7, type: "failed", message: "x" });
    expect(m.failed).toBe("x");
  });

  it("drops events of unregistered (cancelled/closed) jobs instead of buffering them forever", () => {
    const m = new FolderModel();
    unregisterJob(9);
    dispatchFolderEvent({ jobId: 9, type: "entries", entries: [entry("late.txt")] });
    registerJob(9, m); // too late: the job was closed
    expect(m.nodes.size).toBe(0);
  });

  it("drops events after the job finished", () => {
    const m = new FolderModel();
    registerJob(1, m);
    dispatchFolderEvent({ jobId: 1, type: "entries", entries: [entry("a")] });
    dispatchFolderEvent({ jobId: 1, type: "done", summary: summary() });
    expect(m.running).toBe(false);
    dispatchFolderEvent({ jobId: 1, type: "entries", entries: [entry("b")] });
    expect(m.nodes.has("b")).toBe(false);
  });

  it("finishes a job whose done event was buffered before registration", () => {
    const m = new FolderModel();
    dispatchFolderEvent({ jobId: 2, type: "done", summary: summary(true) });
    registerJob(2, m);
    expect(m.summary?.cancelled).toBe(true);
    dispatchFolderEvent({ jobId: 2, type: "entries", entries: [entry("x")] });
    expect(m.nodes.size).toBe(0);
  });

  it("bounds the buffer: old jobs are evicted and progress events are coalesced", () => {
    for (let id = 100; id < 130; id++) dispatchFolderEvent({ jobId: id, type: "entries", entries: [entry("e")] });
    const early = new FolderModel();
    registerJob(100, early); // evicted long ago
    expect(early.nodes.size).toBe(0);
    const late = new FolderModel();
    registerJob(129, late);
    expect(late.nodes.size).toBe(1);

    for (let i = 0; i < 20000; i++) {
      dispatchFolderEvent({ jobId: 500, type: "progress", phase: "scanLeft", done: i, total: 0 });
    }
    const m = new FolderModel();
    registerJob(500, m);
    expect(m.progress?.done).toBe(19999);
  });
});
