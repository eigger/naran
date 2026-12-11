// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NO_DIFF_OPTIONS } from "../editor/diffOptions";
import { useStore, type Tab } from "../store";
import { TabBar } from "./TabBar";

let root: Root | undefined;
const priorAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
const priorResizeObserver = globalThis.ResizeObserver;

function closeButtons(host: HTMLElement): HTMLButtonElement[] {
  const closeLabel = useStore.getState().t("tab.close");
  return Array.from(host.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => (button.getAttribute("aria-label") ?? "").startsWith(closeLabel),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  document.body.innerHTML = "";
  useStore.setState({ tabs: [], activeId: "" });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = priorAct;
  globalThis.ResizeObserver = priorResizeObserver;
});

async function renderTabBar() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(TabBar));
  });
  return host;
}

describe("TabBar close controls", () => {
  it("hides the close button and ignores Delete and middle-click on a sole welcome tab", async () => {
    const welcome: Tab = { id: "sole-welcome", kind: "welcome", left: "", right: "" };
    useStore.setState({ tabs: [welcome], activeId: welcome.id });
    const host = await renderTabBar();

    expect(closeButtons(host)).toHaveLength(0);

    const tabButton = host.querySelector<HTMLButtonElement>(`#tab-${welcome.id}`)!;
    const tabWrapper = tabButton.parentElement!;
    await act(async () => {
      tabButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      tabWrapper.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    });

    expect(useStore.getState().tabs).toEqual([welcome]);
    expect(useStore.getState().tabs[0]).toBe(welcome);
  });

  it("shows close buttons on all tabs when two tabs are open", async () => {
    const first: Tab = { id: "w1", kind: "welcome", left: "", right: "" };
    const second: Tab = { id: "w2", kind: "welcome", left: "", right: "" };
    useStore.setState({ tabs: [first, second], activeId: first.id });
    const host = await renderTabBar();

    expect(closeButtons(host)).toHaveLength(2);
  });

  it("outside Tauri, closes a sole file tab into a welcome tab whose close button is hidden", async () => {
    const file: Tab = { id: "sole-file", kind: "file", left: "left.txt", right: "right.txt", dirty: false, mode: "split", options: NO_DIFF_OPTIONS };
    useStore.setState({ tabs: [file], activeId: file.id });
    const host = await renderTabBar();

    const buttons = closeButtons(host);
    expect(buttons).toHaveLength(1);

    await act(async () => {
      buttons[0].click();
    });

    const tabs = useStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].kind).toBe("welcome");
    expect(closeButtons(host)).toHaveLength(0);
  });
});
