import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_DIFF_OPTIONS } from "./editor/diffOptions";

const closeWindow = vi.hoisted(() => vi.fn(async () => true));
vi.mock("./ipc/api", () => ({ inTauri: true, api: {}, closeWindow }));

import { fileTabHandles, useStore, type Tab } from "./store";

function fileTab(id: string, dirty = false): Tab {
  return { id, kind: "file", left: "left", right: "right", dirty, mode: "split", options: NO_DIFF_OPTIONS };
}

afterEach(() => {
  useStore.getState().closeDialog();
  useStore.setState({ tabs: [], activeId: "" });
  fileTabHandles.clear();
  closeWindow.mockReset();
  closeWindow.mockResolvedValue(true);
});

describe("closing the last tab inside Tauri", () => {
  it("requests a window close and does not add a welcome tab", async () => {
    const tab = fileTab("only");
    useStore.setState({ tabs: [tab], activeId: tab.id });

    await expect(useStore.getState().closeTab(tab.id)).resolves.toBe(true);
    expect(closeWindow).toHaveBeenCalledOnce();
    expect(useStore.getState().tabs).toEqual([]);
  });

  it("does not close the window while other tabs remain", async () => {
    const first = fileTab("a");
    const second = fileTab("b");
    useStore.setState({ tabs: [first, second], activeId: first.id });

    await useStore.getState().closeTab(first.id);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(useStore.getState().tabs).toEqual([second]);
  });

  it("asks once for a discarded dirty last tab, then closes without a second prompt", async () => {
    const tab = fileTab("dirty", true);
    useStore.setState({ tabs: [tab], activeId: tab.id });
    let guardResult: boolean | undefined;
    closeWindow.mockImplementation(async () => {
      // Stands in for the close guard, which asks about whatever dirty tabs remain.
      guardResult = await useStore.getState().canCloseWindow();
      return true;
    });

    const close = useStore.getState().closeTab(tab.id);
    const dialog = useStore.getState().dialog;
    if (dialog?.kind !== "dirty") throw new Error("missing close confirmation");
    dialog.resolve("discard");
    await expect(close).resolves.toBe(true);
    expect(guardResult).toBe(true);
    expect(useStore.getState().dialog).toBeNull();
    expect(closeWindow).toHaveBeenCalledOnce();
    expect(useStore.getState().tabs).toEqual([]);
  });

  it("keeps the tab when the dirty prompt is cancelled", async () => {
    const tab = fileTab("dirty", true);
    useStore.setState({ tabs: [tab], activeId: tab.id });

    const close = useStore.getState().closeTab(tab.id);
    const dialog = useStore.getState().dialog;
    if (dialog?.kind !== "dirty") throw new Error("missing close confirmation");
    dialog.resolve("cancel");
    await expect(close).resolves.toBe(false);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(useStore.getState().tabs).toEqual([tab]);
  });

  it("falls back to a welcome tab when the window cannot be closed", async () => {
    const tab = fileTab("only");
    useStore.setState({ tabs: [tab], activeId: tab.id });
    closeWindow.mockResolvedValue(false);

    await useStore.getState().closeTab(tab.id);
    const tabs = useStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].kind).toBe("welcome");
    expect(useStore.getState().activeId).toBe(tabs[0].id);
  });

  it("refuses the close when a tab arrived after the last one was closed", async () => {
    const tab = fileTab("only");
    const arrived = fileTab("arrived");
    useStore.setState({ tabs: [tab], activeId: tab.id });
    closeWindow.mockImplementation(async () => {
      useStore.setState({ tabs: [arrived], activeId: arrived.id });
      return true;
    });

    await useStore.getState().closeTab(tab.id);
    await expect(useStore.getState().canCloseWindow()).resolves.toBe(false);
    expect(useStore.getState().tabs).toEqual([arrived]);
  });
});

describe("canCloseWindow", () => {
  it("allows closing in the normal case", async () => {
    const tab = fileTab("clean");
    useStore.setState({ tabs: [tab], activeId: tab.id });
    await expect(useStore.getState().canCloseWindow()).resolves.toBe(true);
    expect(useStore.getState().tabs).toEqual([tab]);
  });

  it("adds a welcome tab when a declined close leaves no tabs", async () => {
    useStore.setState({ tabs: [], activeId: "" });
    useStore.setState({ tryCloseAll: async () => false });
    try {
      await expect(useStore.getState().canCloseWindow()).resolves.toBe(false);
      expect(useStore.getState().tabs).toHaveLength(1);
      expect(useStore.getState().tabs[0].kind).toBe("welcome");
    } finally {
      const { tryCloseAll } = (await import("./store")).useStore.getInitialState();
      useStore.setState({ tryCloseAll });
    }
  });
});
