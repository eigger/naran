// Routes backend folder events (tagged with a job id) to the model of the tab that started the job.
// Events can arrive before `compare_folders` returns the job id, so events of unknown ids are
// buffered (bounded) until the job is registered. Events of finished or cancelled jobs are dropped.

import type { FolderProgress, FolderResultEvent } from "../ipc/types";
import type { FolderModel } from "./model";

type Incoming = FolderResultEvent | (FolderProgress & { type: "progress" });

/** Max jobs whose early events are buffered at the same time. */
const MAX_BUFFERED_JOBS = 8;
/** Max buffered events per job (progress events are coalesced, so this rarely matters). */
const MAX_BUFFERED_EVENTS = 5000;
/** How many finished/closed job ids are remembered to drop their late events. */
const MAX_CLOSED_IDS = 256;

const models = new Map<number, FolderModel>();
const buffered = new Map<number, Incoming[]>();
const closed = new Set<number>();

function markClosed(jobId: number) {
  closed.add(jobId);
  if (closed.size > MAX_CLOSED_IDS) closed.delete(closed.values().next().value as number);
}

/** Applies an event; returns true if it ended the job. */
function apply(model: FolderModel, ev: Incoming): boolean {
  switch (ev.type) {
    case "progress":
      model.setProgress(ev);
      return false;
    case "entries":
      model.applyEntries(ev.entries);
      return false;
    case "updates":
      model.applyUpdates(ev.updates);
      return false;
    case "done":
      model.setDone(ev.summary);
      return true;
    case "failed":
      model.setFailed(ev.message);
      return true;
  }
}

export function dispatchFolderEvent(ev: Incoming) {
  if (closed.has(ev.jobId)) return;
  const model = models.get(ev.jobId);
  if (model) {
    if (apply(model, ev)) {
      models.delete(ev.jobId);
      markClosed(ev.jobId);
    }
    return;
  }
  let q = buffered.get(ev.jobId);
  if (!q) {
    q = [];
    buffered.set(ev.jobId, q);
    if (buffered.size > MAX_BUFFERED_JOBS) buffered.delete(buffered.keys().next().value as number);
  }
  if (ev.type === "progress") {
    // Only the newest progress matters.
    const last = q.length - 1;
    if (last >= 0 && q[last].type === "progress") q[last] = ev;
    else q.push(ev);
  } else {
    q.push(ev);
  }
  if (q.length > MAX_BUFFERED_EVENTS) q.splice(0, q.length - MAX_BUFFERED_EVENTS);
}

export function registerJob(jobId: number, model: FolderModel) {
  if (closed.has(jobId)) return;
  models.set(jobId, model);
  const q = buffered.get(jobId) ?? [];
  buffered.delete(jobId);
  for (const ev of q) {
    if (apply(model, ev)) {
      models.delete(jobId);
      markClosed(jobId);
      return;
    }
  }
}

/** The tab no longer wants events of this job (closed, rescanned, cancelled). */
export function unregisterJob(jobId: number) {
  models.delete(jobId);
  buffered.delete(jobId);
  markClosed(jobId);
}

/** Test helper. */
export function resetRegistry() {
  models.clear();
  buffered.clear();
  closed.clear();
}
