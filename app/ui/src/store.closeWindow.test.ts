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
    let prompts = 0;
    closeWindow.mockImplementation(async () => {
      // Stands in for the close guard, which asks about whatever dirty tabs remain.
      if (useStore.getState().tabs.some((t) => t.kind === "file" && t.dirty)) prompts++;
      return true;
    });

    const close = useStore.getState().closeTab(tab.id);
    const dialog = useStore.getState().dialog;
    if (dialog?.kind !== "dirty") throw new Error("missing close confirmation");
    dialog.resolve("discard");
    await expect(close).resolves.toBe(true);
    expect(prompts).toBe(0);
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
});
