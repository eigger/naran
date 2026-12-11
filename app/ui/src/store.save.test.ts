import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_DIFF_OPTIONS } from "./editor/diffOptions";
import { diffOptionsOf, fileTabHandles, useStore, type Tab } from "./store";

function fileTab(id: string): Tab {
  return { id, kind: "file", left: "left", right: "right", dirty: true, mode: "split", options: NO_DIFF_OPTIONS };
}

afterEach(() => {
  useStore.getState().closeDialog();
  useStore.setState({ tabs: [] });
  fileTabHandles.clear();
});

describe("save and close", () => {
  it("offers only discard and cancel when a dirty tab has no save handle", async () => {
    const tab = fileTab("failed");
    useStore.setState({ tabs: [tab] });
    const close = useStore.getState().closeTab(tab.id);
    const dialog = useStore.getState().dialog;
    if (dialog?.kind !== "dirty") throw new Error("missing close confirmation");
    expect(dialog.saveLabel).toBeNull();
    dialog.resolve("cancel");
    await expect(close).resolves.toBe(false);
    expect(useStore.getState().tabs).toEqual([tab]);

    const discard = useStore.getState().closeTab(tab.id);
    const next = useStore.getState().dialog;
    if (next?.kind !== "dirty") throw new Error("missing close confirmation");
    next.resolve("discard");
    await expect(discard).resolves.toBe(true);
    expect(useStore.getState().tabs.some((item) => item.id === tab.id)).toBe(false);
  });

  it("saves healthy tabs even when a dirty tab has no save handle", async () => {
    const failed = fileTab("failed");
    const healthy = fileTab("healthy");
    useStore.setState({ tabs: [failed, healthy] });
    const save = vi.fn(async () => {
      useStore.getState().setDirty(healthy.id, false);
      return true;
    });
    fileTabHandles.set(healthy.id, {
      save,
      isDirty: () => useStore.getState().tabs.some((tab) => tab.id === healthy.id && tab.kind === "file" && tab.dirty),
      isSaving: () => false,
    });
    expect(await useStore.getState().saveAll()).toBe(false);
    expect(save).toHaveBeenCalledOnce();
  });
  it("leaves a pending conflict decision in place when another dialog or close is requested", async () => {
    const store = useStore.getState();
    const choice = store.askDirty({ body: "Conflict", saveLabel: "Overwrite", discardLabel: "Reload" });
    const conflict = useStore.getState().dialog;

    expect(await store.tryCloseAll()).toBe(false);
    expect(await store.askConfirm("Other action")).toBe(false);
    store.openSettings();
    expect(useStore.getState().dialog).toBe(conflict);
    store.closeDialog();
    await expect(choice).resolves.toBe("cancel");
  });

  it("keeps a tab open when edits remain after saving", async () => {
    const tab = fileTab("edited");
    useStore.setState({ tabs: [tab] });
    fileTabHandles.set(tab.id, { save: async () => true, isDirty: () => true, isSaving: () => false });

    const close = useStore.getState().closeTab(tab.id);
    const dialog = useStore.getState().dialog;
    if (dialog?.kind !== "dirty") throw new Error("missing close confirmation");
    dialog.resolve("save");
    await expect(close).resolves.toBe(false);
    expect(useStore.getState().tabs).toEqual([tab]);
  });

  it("detects edits made to an earlier tab while Save All processes a later one", async () => {
    const first = fileTab("first");
    const second = fileTab("second");
    useStore.setState({ tabs: [first, second] });
    let firstDirty = true;
    let secondDirty = true;
    fileTabHandles.set(first.id, {
      save: async () => { firstDirty = false; return true; },
      isDirty: () => firstDirty,
      isSaving: () => false,
    });
    fileTabHandles.set(second.id, {
      save: async () => { firstDirty = true; secondDirty = false; return true; },
      isDirty: () => secondDirty,
      isSaving: () => false,
    });

    await expect(useStore.getState().saveAll()).resolves.toBe(false);
  });

  it("keeps a sole welcome tab open without recreating it when closed", async () => {
    const welcome: Tab = { id: "only-welcome", kind: "welcome", left: "a", right: "b" };
    useStore.setState({ tabs: [welcome], activeId: welcome.id });

    await expect(useStore.getState().closeTab(welcome.id)).resolves.toBe(false);
    expect(useStore.getState().tabs).toEqual([welcome]);
    expect(useStore.getState().tabs[0]).toBe(welcome);
    expect(useStore.getState().activeId).toBe(welcome.id);
  });

  it("closes a welcome tab when another tab exists", async () => {
    const first: Tab = { id: "w1", kind: "welcome", left: "", right: "" };
    const second: Tab = { id: "w2", kind: "welcome", left: "", right: "" };
    useStore.setState({ tabs: [first, second], activeId: first.id });

    await expect(useStore.getState().closeTab(first.id)).resolves.toBe(true);
    expect(useStore.getState().tabs).toEqual([second]);
    expect(useStore.getState().activeId).toBe(second.id);
  });

  it("outside Tauri, replaces a sole clean file tab with a fresh welcome tab on close", async () => {
    const cleanFile: Tab = { id: "only-file", kind: "file", left: "a", right: "b", dirty: false, mode: "split", options: NO_DIFF_OPTIONS };
    useStore.setState({ tabs: [cleanFile], activeId: cleanFile.id });

    await expect(useStore.getState().closeTab(cleanFile.id)).resolves.toBe(true);
    const tabs = useStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].kind).toBe("welcome");
    expect(useStore.getState().activeId).toBe(tabs[0].id);
  });
});

describe("syntax highlighting setting", () => {
  it("is on by default and is saved like the other display settings", async () => {
    expect(useStore.getState().settings.syntaxHighlight).toBe(true);
    await useStore.getState().updateSettings({ syntaxHighlight: false });
    expect(useStore.getState().settings.syntaxHighlight).toBe(false);
    expect(useStore.getState().settings.showWhitespace).toBe(false);
    await useStore.getState().updateSettings({ syntaxHighlight: true });
    expect(useStore.getState().settings.syntaxHighlight).toBe(true);
  });

  it("persists missingLinesDisplay across none, box, and label modes", async () => {
    expect(useStore.getState().settings.missingLinesDisplay).toBe("label");
    await useStore.getState().updateSettings({ missingLinesDisplay: "box" });
    expect(useStore.getState().settings.missingLinesDisplay).toBe("box");
    await useStore.getState().updateSettings({ missingLinesDisplay: "none" });
    expect(useStore.getState().settings.missingLinesDisplay).toBe("none");
    await useStore.getState().updateSettings({ missingLinesDisplay: "label" });
    expect(useStore.getState().settings.missingLinesDisplay).toBe("label");
  });

  it("persists diffLineTone across soft, vivid, and minimal modes", async () => {
    expect(useStore.getState().settings.diffLineTone).toBe("soft");
    await useStore.getState().updateSettings({ diffLineTone: "vivid" });
    expect(useStore.getState().settings.diffLineTone).toBe("vivid");
    await useStore.getState().updateSettings({ diffLineTone: "minimal" });
    expect(useStore.getState().settings.diffLineTone).toBe("minimal");
    await useStore.getState().updateSettings({ diffLineTone: "soft" });
    expect(useStore.getState().settings.diffLineTone).toBe("soft");
  });
});

describe("comparison options", () => {
  it("keeps options per file tab and remembers them for new tabs", () => {
    const tab = fileTab("opts");
    useStore.setState({ tabs: [tab] });
    const next = { ignoreWhitespace: true, ignoreCase: false, ignoreBlankLines: true };
    useStore.getState().setDiffOptions(tab.id, next);
    const updated = useStore.getState().tabs[0];
    expect(updated.kind === "file" && updated.options).toEqual(next);
    expect(useStore.getState().settings.ignoreWhitespace).toBe(true);
    expect(useStore.getState().settings.ignoreBlankLines).toBe(true);
    expect(diffOptionsOf(useStore.getState().settings)).toEqual(next);
    useStore.getState().setDiffOptions(tab.id, NO_DIFF_OPTIONS);
  });
});
