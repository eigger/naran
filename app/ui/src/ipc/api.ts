// Typed wrappers around the Tauri backend. Falls back to an in-memory mock in a plain browser
// (used for UI development and the browser preview).

import type {
  CompareOptions,
  CompareResult,
  DiffOptions,
  FileContent,
  FolderOptions,
  FolderProgress,
  FolderResultEvent,
  EolRun,
  LineEnding,
  OpenRequest,
  RecentEntry,
  RecentKind,
  Settings,
} from "./types";
import { mock } from "./mock";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri) return mock.invoke<T>(cmd, args);
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

let watchSeq = 0;

export const api = {
  showReadyWindow: (dark: boolean) => call<void>("show_ready_window", { dark }),
  openFile: (path: string, encoding?: string) => call<FileContent>("open_file", { path, encoding }),
  saveFile: (
    path: string,
    text: string,
    encoding: string,
    bom: boolean,
    lineEnding: LineEnding,
    lineEndingRuns: EolRun[] | undefined,
    expectedFingerprint: string,
  ) => call<{ status: "saved" | "conflict"; fingerprint: string }>("save_file", { path, text, encoding, bom, lineEnding, lineEndingRuns, expectedFingerprint }),
  fileFingerprint: (path: string) => call<string>("file_fingerprint", { path }),
  /** `seq` orders calls of a tab: the backend drops one that arrives after a newer one. */
  watchFiles: (tabId: string, paths: string[]) => call<void>("watch_files", { tabId, seq: ++watchSeq, paths }),
  clearFileWatches: () => call<void>("clear_file_watches"),
  openCompare: (left: string, right: string, options?: CompareOptions) =>
    call<CompareResult>("open_compare", { left, right, options }),
  diffText: (left: string, right: string, options?: Partial<DiffOptions>) =>
    call<number[]>("diff_text", { left, right, options }),
  classifyPaths: (left: string, right: string) => call<OpenRequest>("classify_paths", { left, right }),
  openFolderWindow: (left: string, right: string) => call<void>("open_folder_window", { left, right }),
  takeInitialRequests: () => call<OpenRequest[]>("take_initial_requests"),
  compareFolders: (left: string, right: string, options?: FolderOptions) =>
    call<number>("compare_folders", { left, right, options }),
  cancelJob: (jobId: number) => call<boolean>("cancel_job", { jobId }),
  getSettings: () => call<Settings>("get_settings"),
  getRecent: () => call<RecentEntry[]>("get_recent"),
  pathsExist: (paths: string[]) => call<boolean[]>("paths_exist", { paths }),
  recordRecent: (kind: RecentKind, left: string, right: string) => call<void>("record_recent", { kind, left, right }),
  removeRecent: (kind: RecentKind, left: string, right: string) => call<void>("remove_recent", { kind, left, right }),
  clearRecent: () => call<void>("clear_recent"),
  setSettings: (patch: Partial<Settings>) => call<Settings>("set_settings", { patch }),
};

type Unlisten = () => void;

async function listen<T>(name: string, handler: (payload: T) => void): Promise<Unlisten> {
  if (!inTauri) return mock.listen(name, handler as (p: unknown) => void);
  const { listen: tauriListen } = await import("@tauri-apps/api/event");
  return tauriListen<T>(name, (e) => handler(e.payload));
}

export const events = {
  onOpenRequest: (h: (r: OpenRequest) => void) => listen<OpenRequest>("open-request", h),
  onFileChanged: (h: (e: { path: string }) => void) => listen<{ path: string }>("file-changed", h),
  onFolderProgress: (h: (p: FolderProgress) => void) => listen<FolderProgress>("folder-progress", h),
  onFolderResult: (h: (e: FolderResultEvent) => void) => listen<FolderResultEvent>("folder-result", h),
};

/** Native folder/file picker. Returns null when cancelled or unavailable. */
export async function pickPath(directory: boolean): Promise<string | null> {
  if (!inTauri) return window.prompt(directory ? "Folder path" : "File path") || null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory, multiple: false });
  return typeof r === "string" ? r : null;
}

export type FileDropEvent = { type: "over" | "leave" } | { type: "drop"; paths: string[] };

/**
 * Subscribes to OS file drag and drop through Tauri (the webview itself never sees DOM drag
 * events while Tauri's drag-drop handling is on). Gives real file paths. Returns an unsubscribe.
 */
export async function onFileDrop(handler: (e: FileDropEvent) => void): Promise<Unlisten> {
  if (!inTauri) return () => {};
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((e) => {
    const p = e.payload;
    if (p.type === "enter" || p.type === "over") handler({ type: "over" });
    else if (p.type === "leave") handler({ type: "leave" });
    else if (p.type === "drop") handler({ type: "drop", paths: p.paths });
  });
}

/**
 * Requests closing the current window through the normal close path (so the close guard runs and
 * the window state is saved). Resolves false when it cannot be requested, e.g. outside Tauri.
 */
export async function closeWindow(): Promise<boolean> {
  if (!inTauri) return false;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
    return true;
  } catch (error) {
    console.error("Could not close the window", error);
    return false;
  }
}

/** Intercepts the window close request (used to warn about unsaved changes). */
export async function guardWindowClose(canClose: () => Promise<boolean> | boolean): Promise<Unlisten> {
  if (!inTauri) {
    const h = (e: BeforeUnloadEvent) => {
      if (!canCloseSync()) e.preventDefault();
    };
    const canCloseSync = () => {
      const r = canClose();
      return typeof r === "boolean" ? r : true;
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  return win.onCloseRequested(async (e) => {
    if (!(await canClose())) {
      e.preventDefault();
    } else {
      // Destroy directly: close() would re-enter this handler.
      e.preventDefault();
      await win.destroy();
    }
  });
}
