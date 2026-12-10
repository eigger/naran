// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_DIFF_OPTIONS } from "../editor/diffOptions";
import { DEFAULT_SETTINGS, fileTabHandles, useStore } from "../store";
import { DialogHost } from "./Dialogs";
import { FileTab } from "./FileTab";
import { FolderTab } from "./FolderTab";
import { Welcome } from "./Welcome";

const mocks = vi.hoisted(() => ({
  openCompare: vi.fn(),
  compareFolders: vi.fn(),
  cancelJob: vi.fn(),
  setSettings: vi.fn(),
}));

vi.mock("../ipc/api", () => ({
  inTauri: false,
  pickPath: vi.fn(async () => null),
  onFileDrop: vi.fn(async () => () => {}),
  api: {
    getRecent: vi.fn(async () => []),
    pathsExist: vi.fn(async () => []),
    removeRecent: vi.fn(async () => {}),
    clearRecent: vi.fn(async () => {}),
    openCompare: mocks.openCompare,
    diffText: vi.fn(async () => []),
    watchFiles: vi.fn(async () => {}),
    compareFolders: mocks.compareFolders,
    cancelJob: mocks.cancelJob,
    setSettings: mocks.setSettings,
  },
  events: {
    onFileChanged: vi.fn(async () => () => {}),
    onFolderResult: vi.fn(async () => () => {}),
    onFolderProgress: vi.fn(async () => () => {}),
  },
}));

let root: Root | undefined;
const priorAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
const priorGetClientRects = Range.prototype.getClientRects;
const priorGetBoundingClientRect = Range.prototype.getBoundingClientRect;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
  }
  if (!window.ResizeObserver) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
  mocks.openCompare.mockReset();
  mocks.compareFolders.mockReset().mockResolvedValue(1);
  mocks.cancelJob.mockReset().mockResolvedValue(undefined);
  mocks.setSettings.mockReset().mockResolvedValue(undefined);
  useStore.setState({
    tabs: [],
    activeId: "",
    settings: { ...DEFAULT_SETTINGS, language: "en" },
    dialog: null,
    toasts: [],
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  fileTabHandles.clear();
  Range.prototype.getClientRects = priorGetClientRects;
  Range.prototype.getBoundingClientRect = priorGetBoundingClientRect;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = priorAct;
});

function mount(node: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  return { host, render: () => act(async () => root!.render(node)) };
}

describe("PR 4 UI interactions", () => {
  it("enables Welcome swap when one path is entered and swaps left/right", async () => {
    const tab = { id: "w1", kind: "welcome" as const, left: "", right: "" };
    useStore.setState({ tabs: [tab], activeId: "w1" });

    function Host() {
      const current = useStore((s) => s.tabs.find((x) => x.id === "w1")) as typeof tab;
      return createElement(Welcome, { tab: current });
    }

    const { host, render } = mount(createElement(Host));
    await render();

    const swapBtn = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Swap left and right"))!;
    expect(swapBtn().disabled).toBe(true);

    await act(async () => useStore.getState().setWelcomePaths("w1", { left: "C:\\only-left.txt" }));
    expect(swapBtn().disabled).toBe(false);

    await act(async () => swapBtn().click());
    expect(useStore.getState().tabs[0]).toMatchObject({ left: "", right: "C:\\only-left.txt" });
  });

  it("commits excluded names on Enter and renders non-primary close button in settings", async () => {
    useStore.setState({ dialog: { kind: "settings" } });
    const { host, render } = mount(createElement(DialogHost));
    await render();

    const excludeInput = host.querySelector<HTMLInputElement>('input[id$="-exclude"]')!;
    await act(async () => {
      setInputValue(excludeInput, ".git, dist, build");
    });
    await act(async () => {
      excludeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(useStore.getState().settings.excludeNames).toEqual([".git", "dist", "build"]);

    const closeBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Close")!;
    expect(closeBtn.className).toBe("btn");
  });

  it("highlights dirty patterns, clears search via button/Escape, shows modified header, and swaps in FolderTab", async () => {
    const tab = { id: "d1", kind: "folder" as const, left: "C:\\left-dir", right: "C:\\right-dir" };
    useStore.setState({ tabs: [tab], activeId: "d1" });

    function Host() {
      const current = useStore((s) => s.tabs.find((x) => x.id === "d1")) as typeof tab;
      return createElement(FolderTab, { tab: current });
    }

    const { host, render } = mount(createElement(Host));
    await render();
    await flush();

    // Modified column headers are rendered twice (left and right).
    const headers = Array.from(host.querySelectorAll('[role="columnheader"]')).map((el) => el.textContent);
    expect(headers.filter((text) => text === "Modified")).toHaveLength(2);

    // Unapplied pattern change highlights Apply button.
    const patternInput = host.querySelector<HTMLInputElement>('input[aria-label^="File name patterns"]')!;
    const applyBtn = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Apply")!;
    expect(applyBtn().className).not.toContain("active");
    await act(async () => setInputValue(patternInput, "*.ts"));
    expect(applyBtn().className).toContain("active");
    await act(async () => applyBtn().click());
    expect(applyBtn().className).not.toContain("active");

    // Search clear button and Escape key clear query.
    const searchInput = host.querySelector<HTMLInputElement>('input[placeholder="Search by name"]')!;
    await act(async () => setInputValue(searchInput, "main"));
    const clearBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    expect(clearBtn).not.toBeNull();
    await act(async () => clearBtn.click());
    expect(searchInput.value).toBe("");

    await act(async () => setInputValue(searchInput, "readme"));
    await act(async () => searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(searchInput.value).toBe("");

    // Swapping folders cancels previous scan and restarts with swapped paths.
    const swapBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Swap left and right"]')!;
    await act(async () => swapBtn.click());
    await flush();
    expect(useStore.getState().tabs[0]).toMatchObject({ left: "C:\\right-dir", right: "C:\\left-dir" });
    expect(mocks.cancelJob).toHaveBeenCalled();
    expect(mocks.compareFolders).toHaveBeenLastCalledWith("C:\\right-dir", "C:\\left-dir", expect.any(Object));
  });

  it("swaps sides safely in FileTab without double-toggling on rapid clicks and clears stale metadata", async () => {
    const fileContent = (text: string) => ({
      text,
      encoding: "UTF-8",
      bom: false,
      lineEnding: "lf" as const,
      mixedLineEndings: false,
      hasDecodeErrors: false,
      isBinary: false,
      size: text.length,
      fingerprint: text,
    });
    let resolveSecond!: (value: unknown) => void;
    mocks.openCompare
      .mockResolvedValueOnce({
        left: fileContent("a"),
        right: fileContent("b"),
        hunks: [0, 1, 0, 1],
        identical: false,
      })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const tab = {
      id: "f1",
      kind: "file" as const,
      left: "C:\\a.txt",
      right: "C:\\b.txt",
      dirty: false,
      mode: "split" as const,
      options: NO_DIFF_OPTIONS,
    };
    useStore.setState({ tabs: [tab], activeId: "f1" });

    function Host() {
      const current = useStore((s) => s.tabs.find((x) => x.id === "f1")) as typeof tab;
      return createElement(FileTab, { tab: current, active: true });
    }

    const { host, render } = mount(createElement(Host));
    await render();
    await flush();

    const swapBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Swap left and right"]')!;
    expect(swapBtn().disabled).toBe(false);
    expect(host.querySelectorAll("select")).toHaveLength(4);

    // Two rapid clicks only trigger one swap because loading state engages synchronously.
    await act(async () => {
      swapBtn().click();
      swapBtn().click();
    });
    expect(useStore.getState().tabs[0]).toMatchObject({ left: "C:\\b.txt", right: "C:\\a.txt" });
    expect(host.querySelectorAll("select")).toHaveLength(0);
    expect(swapBtn().disabled).toBe(true);

    resolveSecond({
      left: fileContent("b"),
      right: fileContent("a"),
      hunks: [0, 1, 0, 1],
      identical: false,
    });
    await flush();
    expect(swapBtn().disabled).toBe(false);
    expect(mocks.openCompare).toHaveBeenLastCalledWith("C:\\b.txt", "C:\\a.txt", expect.any(Object));
  });
});
