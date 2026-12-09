// @vitest-environment jsdom
// An external reload rebuilds the views with `build` (see FileTab.reloadSide). Whatever was pending
// from the deferred full re-diff must be gone afterwards: no stale flag, no timer that lands chunks
// of the old texts, and the dirty baseline of the reloaded side is the new text.
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { EditorView } from "@codemirror/view";
import { CompareController, type CompareSnapshot } from "./compareController";
import { diffLinesWith, type DiffOptions } from "./diffOptions";
import { SYNC_REDIFF_MAX_LINES } from "./fullRediff";

const ws: DiffOptions = { ignoreWhitespace: true, ignoreCase: false, ignoreBlankLines: false };
const N = SYNC_REDIFF_MAX_LINES + 500;
const lines = (change?: (i: number) => string | undefined) =>
  Array.from({ length: N }, (_, i) => change?.(i) ?? `line ${i}`).join("\n");

let host: HTMLElement;
let last: CompareSnapshot;
let rediff: Mock<(l: string, r: string, o: DiffOptions) => Promise<number[]>>;
let ctrl: CompareController;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  rediff = vi.fn(async (l: string, r: string, o: DiffOptions) => diffLinesWith(l, r, o));
  ctrl = new CompareController(host, {
    fontSize: 13,
    collapseMinLines: 4,
    dark: false,
    phrases: {},
    rediff,
    onChange: (s) => {
      last = s;
    },
  });
});

afterEach(() => {
  ctrl.destroy();
  host.remove();
  vi.useRealTimers();
});

const viewOf = (mode: "split" | "unified"): EditorView => {
  const c = ctrl as unknown as { mv: { b: EditorView } | null; uv: EditorView | null };
  return (mode === "split" ? c.mv!.b : c.uv!) as EditorView;
};

describe.each(["split", "unified"] as const)("reload while a full re-diff is pending (%s)", (mode) => {
  it("clears the stale state and never lands chunks of the old texts", async () => {
    const left = lines();
    const right = lines((i) => (i === 10 ? "  line 10" : undefined));
    ctrl.build(mode, left, right, diffLinesWith(left, right, ws), true, ws);
    expect(last.rediffPending).toBe(false);

    // An edit above the changes makes the chunks approximate until the deferred diff lands.
    viewOf(mode).dispatch({ changes: { from: 0, insert: "x" } });
    expect(last.rediffPending).toBe(true);
    expect(last.dirtyRight).toBe(true);

    // The external reload: new right text, re-diffed with the tab's options, built over the old views.
    const fresh = lines((i) => (i === 500 ? "changed 500" : undefined));
    ctrl.build(mode, left, fresh, diffLinesWith(left, fresh, ws), false, ws);
    ctrl.markSaved("right", ctrl.getDocs().right);
    expect(last.rediffPending).toBe(false);
    expect(last.dirtyRight).toBe(false);
    expect(last.chunkCount).toBe(1);

    // The timer of the old views must be gone: nothing is re-diffed or landed later.
    await vi.advanceTimersByTimeAsync(2000);
    expect(rediff).not.toHaveBeenCalled();
    expect(last.chunkCount).toBe(1);
    expect(last.dirtyLeft).toBe(false);
    expect(last.dirtyRight).toBe(false);
  }, 30_000);

  it("a landing re-diff after the reload does not count as an edit", async () => {
    const left = lines();
    const right = lines((i) => (i === 10 ? "  line 10" : undefined));
    ctrl.build(mode, left, right, diffLinesWith(left, right, ws), true, ws);
    viewOf(mode).dispatch({ changes: { from: 0, insert: "x" } });
    await vi.advanceTimersByTimeAsync(1000); // the deferred diff lands
    expect(rediff).toHaveBeenCalledTimes(1);
    expect(last.rediffPending).toBe(false);
    // Only the typed character is a change: the landing itself left the baselines alone.
    expect(last.dirtyLeft).toBe(false);
    expect(last.dirtyRight).toBe(true);
  }, 30_000);
});

describe("view state across a rebuild with alignment pads", () => {
  it("restores the cursor of the focused side", () => {
    const blank: DiffOptions = { ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: true };
    const left = "a\n\nb\nc\nd";
    const right = "a\nb\nc\nd";
    ctrl.build("split", left, right, diffLinesWith(left, right, blank), true, blank);
    viewOf("split").dispatch({ selection: { anchor: 4 } });
    const state = ctrl.captureViewState();
    expect(state).not.toBeNull();
    const more = `${right}\ne`;
    ctrl.build("split", left, more, diffLinesWith(left, more, blank), false, blank);
    ctrl.restoreViewState(state!);
    expect(viewOf("split").state.selection.main.head).toBe(4);
  });
});
