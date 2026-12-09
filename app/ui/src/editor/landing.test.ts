// @vitest-environment jsdom
// Landing a deferred full re-diff must not touch the text (so undo stays intact) and accept /
// revert must be blocked while the chunks are only approximate. Runs the real MergeView and
// unifiedMergeView, so an @codemirror/merge upgrade that changes the internals fails here loudly.
import { describe, expect, it } from "vitest";
import { EditorState, type StateEffectType } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { acceptChunk, Chunk, getChunks, getOriginalDoc, MergeView, rejectChunk, unifiedMergeView } from "@codemirror/merge";
import { diffLinesWith, type DiffOptions } from "./diffOptions";
import { diffConfigFor, findSetChunks, landSplit, landUnified, staleGuard, SYNC_REDIFF_MAX_LINES, type FullRediffConfig } from "./fullRediff";
import { makeOverride } from "./hunks";

const ws: DiffOptions = { ignoreWhitespace: true, ignoreCase: false, ignoreBlankLines: false };
const N = SYNC_REDIFF_MAX_LINES + 1000; // per side: above the synchronous limit

const configFor = (a: string, b: string) => {
  const conf = diffConfigFor(makeOverride(a, b, diffLinesWith(a, b, ws), ws), ws) as FullRediffConfig;
  const state = { stale: 0 };
  conf.onStale = () => state.stale++;
  return { conf, state };
};

describe("split view landing", () => {
  const a = Array.from({ length: N }, (_, i) => `line ${i}`).join("\n");
  const b = Array.from({ length: N }, (_, i) => (i === 100 ? "other 100" : `line ${i}`)).join("\n");

  it("lands without a text change: undo after landing restores the original text", () => {
    const { conf, state } = configFor(a, b);
    let setter: StateEffectType<readonly Chunk[]> | null = null;
    const watch = EditorView.updateListener.of((u) => {
      setter ??= findSetChunks(u, mv.chunks);
    });
    const mv: MergeView = new MergeView({
      a: { doc: a, extensions: [history(), watch] },
      b: { doc: b, extensions: [history(), watch] },
      parent: document.body,
      diffConfig: conf,
    });
    expect(mv.chunks).toHaveLength(1);

    mv.a.dispatch({ changes: { from: 0, insert: "abc" }, userEvent: "input.type" });
    expect(state.stale).toBeGreaterThan(0); // big document: chunks were only mapped
    expect(setter).not.toBeNull(); // the effect type is recognized from the first edit
    expect(mv.chunks).toHaveLength(1);

    landSplit(mv, setter!, conf);
    expect(mv.chunks).toHaveLength(2); // the typed line now differs too
    expect(getChunks(mv.a.state)?.chunks).toBe(mv.chunks);
    expect(getChunks(mv.b.state)?.chunks).toBe(mv.chunks);
    expect(mv.a.state.doc.toString()).toBe("abc" + a);

    undo({ state: mv.a.state, dispatch: (tr) => mv.a.dispatch(tr) });
    expect(mv.a.state.doc.toString()).toBe(a);
    mv.destroy();
  });
});

describe("split view revert buttons after landing", () => {
  it("re-renders the buttons from the new chunk list", async () => {
    const a = Array.from({ length: N }, (_, i) => `line ${i}`).join("\n");
    const b = Array.from({ length: N }, (_, i) => (i === 20 ? "other 20" : `line ${i}`)).join("\n");
    const { conf } = configFor(a, b);
    let setter: StateEffectType<readonly Chunk[]> | null = null;
    const watch = EditorView.updateListener.of((u) => {
      setter ??= findSetChunks(u, mv.chunks);
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const mv: MergeView = new MergeView({
      a: { doc: a, extensions: [watch] },
      b: { doc: b, extensions: [watch] },
      parent: host,
      diffConfig: conf,
      revertControls: "a-to-b",
      renderRevertControl: () => document.createElement("div"),
    });
    const frames = async () => {
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
    };
    const buttons = () => [...host.querySelectorAll<HTMLElement>("[data-chunk]")].map((e) => e.dataset.chunk);
    await frames();
    mv.a.dispatch({ changes: { from: 0, insert: "abc" }, userEvent: "input.type" });
    await frames(); // the edit's own measure pass runs before the deferred landing (as in the app)
    landSplit(mv, setter!, conf);
    await frames();
    expect(mv.chunks).toHaveLength(2);
    expect(buttons()).toEqual(["0", "1"]);
    mv.destroy();
  });
});

describe("unified view while chunks are stale", () => {
  const rest = Array.from({ length: N }, (_, i) => `N${i}`).join("\n");
  const orig = `L1\nOLD\n${rest}`;
  const text = `L1\nNEW\n${rest}`;

  const make = (isStale: () => boolean, blocked: () => void) => {
    const { conf, state } = configFor(orig, text);
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: text,
        extensions: [history(), staleGuard(isStale, blocked), unifiedMergeView({ original: orig, diffConfig: conf, mergeControls: false })],
      }),
    });
    return { view, conf, state };
  };

  it("blocks accept and revert while stale, widens mapped chunks to whole lines, and works after landing", () => {
    let stale = false;
    let blocked = 0;
    const { view, conf, state } = make(() => stale, () => blocked++);
    expect(getChunks(view.state)?.chunks).toHaveLength(1);

    // Delete "EW\nN": the edit crosses the chunk's end.
    view.dispatch({ changes: { from: 4, to: 8 }, userEvent: "delete" });
    stale = state.stale > 0;
    expect(stale).toBe(true);
    const doc = view.state.doc;
    for (const c of getChunks(view.state)!.chunks) {
      expect(c.fromB === doc.lineAt(Math.min(c.fromB, doc.length)).from).toBe(true);
      expect(c.toB > doc.length || doc.lineAt(c.toB).from === c.toB).toBe(true);
    }

    const before = view.state.doc.toString();
    const origBefore = getOriginalDoc(view.state).toString();
    rejectChunk(view, 3);
    acceptChunk(view, 3);
    expect(blocked).toBe(2);
    expect(view.state.doc.toString()).toBe(before);
    expect(getOriginalDoc(view.state).toString()).toBe(origBefore);

    // Landing: no text change, exact chunks, and a revert now restores the original text.
    landUnified(view, conf);
    stale = false;
    const chunks = getChunks(view.state)!.chunks;
    expect(chunks).toHaveLength(1);
    expect(view.state.doc.toString()).toBe(before);
    rejectChunk(view, chunks[0].fromB);
    expect(view.state.doc.toString()).toBe(orig);
    view.destroy();
  });

  it("landing keeps the undo history intact", () => {
    let stale = false;
    const { view, conf, state } = make(() => stale, () => {});
    view.dispatch({ changes: { from: 0, insert: "abc" }, userEvent: "input.type" });
    stale = state.stale > 0;
    landUnified(view, conf);
    stale = false;
    undo(view);
    expect(view.state.doc.toString()).toBe(text);
    view.destroy();
  });
});
