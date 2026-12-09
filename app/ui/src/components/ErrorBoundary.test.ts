// @vitest-environment jsdom
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { DEFAULT_SETTINGS, fileTabHandles, useStore } from "../store";
import { NO_DIFF_OPTIONS } from "../editor/diffOptions";

const controls = vi.hoisted(() => ({ fail: false, mounts: 0 }));
vi.mock("./FileTab", () => ({ FileTab: ({ tab }: { tab: { id: string } }) => {
  const [value, setValue] = useState("");
  useEffect(() => { if (tab.id === "healthy") controls.mounts++; }, []);
  useEffect(() => { if (tab.id === "faulty" && controls.fail) throw new Error("effect failure"); });
  return tab.id === "healthy" ? createElement("input", { value, onInput: (e) => setValue(e.currentTarget.value) }) : createElement("span", null, "working");
} }));
vi.mock("./FolderTab", () => ({ FolderTab: () => {
  if (controls.fail) throw new Error("render failure");
  return createElement("span", null, "working");
} }));
vi.mock("./TabBar", () => ({ TabBar: () => null }));
vi.mock("./Welcome", () => ({ Welcome: () => null }));
vi.mock("./Dialogs", () => ({ DialogHost: () => null, Toasts: () => null }));
vi.mock("./UpdateSettings", () => ({ startUpdateCheck: vi.fn(), UpdateOverlay: () => null, useUpdateInProgress: () => false }));
vi.mock("../ipc/api", () => ({ inTauri: false, api: { clearFileWatches: () => new Promise(() => {}) }, events: { onFolderResult: async () => () => {}, onFolderProgress: async () => () => {} }, guardWindowClose: async () => () => {} }));

let root: Root | undefined;
const priorAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
afterEach(async () => {
  if (root) await act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  fileTabHandles.clear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = priorAct;
  vi.restoreAllMocks();
});

describe("tab error isolation", () => {
  it.each(["file", "folder"] as const)("keeps another tab's edits through a %s failure and retry", async (kind) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
    controls.fail = false;
    controls.mounts = 0;
    const file = { kind: "file" as const, left: "a", right: "b", dirty: false, mode: "split" as const, options: NO_DIFF_OPTIONS };
    const faulty = kind === "file" ? { ...file, id: "faulty" } : { id: "faulty", kind, left: "a", right: "b" };
    useStore.setState({ tabs: [{ ...file, id: "healthy" }, faulty], activeId: "healthy", settings: { ...DEFAULT_SETTINGS, language: "en" } });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(() => root!.render(createElement(App)));
    const input = host.querySelector("input")!;
    await act(() => {
      input.value = "unsaved edit";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    controls.fail = true;
    await act(() => useStore.getState().activate("faulty"));
    expect(host.textContent).toContain("This tab encountered an error");
    expect(host.querySelector("input")).toBe(input);
    expect(input.value).toBe("unsaved edit");
    controls.fail = false;
    await act(() => host.querySelector("button")!.click());
    expect(host.textContent).toContain("working");
    await act(() => useStore.getState().activate("healthy"));
    expect(host.querySelector("input")).toBe(input);
    expect(input.value).toBe("unsaved edit");
    expect(controls.mounts).toBe(1);
  });

});
