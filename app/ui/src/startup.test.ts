// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const startup = vi.hoisted(() => ({ theme: "dark", systemDark: false, ready: vi.fn(), setTheme: vi.fn() }));
const previousMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const previousAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
vi.mock("./App", () => ({ App: () => null }));
vi.mock("./components/ErrorBoundary", () => ({ ErrorBoundary: ({ children }: { children: unknown }) => children }));
vi.mock("./ipc/api", () => ({
  inTauri: true,
  api: {
    getSettings: async () => ({ theme: startup.theme }),
    showReadyWindow: startup.ready,
  },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: startup.setTheme }) }));
vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return { ...actual, createRoot: vi.fn(actual.createRoot) };
});

afterEach(async () => {
  const root = vi.mocked(createRoot).mock.results[0]?.value;
  if (root) await act(() => root.unmount());
  vi.mocked(createRoot).mockClear();
  document.body.innerHTML = "";
  delete document.documentElement.dataset.theme;
  if (previousMatchMedia) Object.defineProperty(window, "matchMedia", previousMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousAct;
  vi.resetModules();
});

it.each([
  ["dark", false, "dark", true],
  ["light", true, "light", false],
  ["system", true, "dark", true],
  ["system", false, "light", false],
] as const)("reveals with saved %s theme and system dark=%s", async (theme, systemDark, expected, dark) => {
  startup.theme = theme;
  startup.systemDark = systemDark;
  let finishApplyingTheme!: () => void;
  startup.setTheme.mockReset().mockReturnValue(new Promise<void>((resolve) => {
    finishApplyingTheme = resolve;
  }));
  const observed: Array<{ theme: string | undefined; dark: boolean; nativeTheme: unknown }> = [];
  startup.ready.mockReset().mockImplementation(async (actual: boolean) => {
    observed.push({ theme: document.documentElement.dataset.theme, dark: actual, nativeTheme: startup.setTheme.mock.calls[0]?.[0] });
  });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: startup.systemDark }) });
  document.body.innerHTML = '<div id="root"></div>';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => { await import("./main"); });
  expect(startup.setTheme).toHaveBeenCalledWith(theme === "system" ? null : theme);
  expect(startup.ready).not.toHaveBeenCalled();
  await act(async () => finishApplyingTheme());
  expect(startup.ready).toHaveBeenCalledOnce();
  expect(observed).toEqual([{ theme: expected, dark, nativeTheme: theme === "system" ? null : theme }]);
});
