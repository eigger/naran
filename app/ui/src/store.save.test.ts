import { afterEach, describe, expect, it } from "vitest";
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
