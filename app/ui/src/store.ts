import { create } from "zustand";
import { api, closeWindow, inTauri } from "./ipc/api";
import type { DiffOptions, OpenRequest, Settings, ViewMode } from "./ipc/types";
import { resolveLang, translate, type Key, type Lang } from "./i18n";
import { basename, errorMessage } from "./util";

export type Tab =
  | { id: string; kind: "welcome"; left: string; right: string }
  | { id: string; kind: "file"; left: string; right: string; dirty: boolean; mode: ViewMode; options: DiffOptions }
  | { id: string; kind: "folder"; left: string; right: string };

export interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

export type DirtyChoice = "save" | "discard" | "cancel";

export type Dialog =
  | {
      kind: "dirty";
      title: string;
      body: string;
      discardLabel: string;
      /** Label of the primary "save" button; null hides it. */
      saveLabel: string | null;
      safeDefault?: boolean;
      resolve: (c: DirtyChoice) => void;
    }
  | { kind: "confirm"; body: string; safeDefault?: boolean; okLabel?: string; resolve: (ok: boolean) => void }
  | { kind: "settings" };

/** Per-tab imperative hooks registered by the file compare view (save from outside the view). */
export const fileTabHandles = new Map<string, {
  save(): Promise<boolean>;
  isDirty(): boolean;
  isSaving(): boolean;
}>();

export function isDirtyFileTab(tab: Tab): boolean {
  return tab.kind === "file" && (fileTabHandles.get(tab.id)?.isDirty() ?? tab.dirty);
}

/** Keep the last remaining start screen tab in place: closing it must not flicker or close the window. */
export function canCloseTab(tabs: readonly Tab[], tab: Tab): boolean {
  return !(tabs.length === 1 && tab.kind === "welcome");
}

export function anySaving(): boolean {
  if (savingAll) return true;
  for (const handle of fileTabHandles.values()) {
    if (handle.isSaving()) return true;
  }
  return false;
}

/** Per-tab "compare again" (F5 / Ctrl+R), registered by file and folder tabs. */
export const recompareHandles = new Map<string, () => void>();

/** Comparison options of new file tabs: the last choice, saved in the settings. */
export function diffOptionsOf(s: Pick<Settings, "ignoreWhitespace" | "ignoreCase" | "ignoreBlankLines">): DiffOptions {
  return { ignoreWhitespace: s.ignoreWhitespace, ignoreCase: s.ignoreCase, ignoreBlankLines: s.ignoreBlankLines };
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  language: "system",
  fontSize: 13,
  collapseMinLines: 8,
  excludeNames: [".git", "node_modules"],
  fileFilter: "all",
  filePatterns: null,
  fileViewMode: "split",
  folderStatuses: [],
  folderFilesOnly: false,
  compareContents: true,
  ignoreWhitespace: false,
  ignoreCase: false,
  ignoreBlankLines: false,
  showWhitespace: false,
  syntaxHighlight: true,
  missingLinesDisplay: "label",
  diffLineTone: "soft",
  autoCheckUpdates: true,
};

interface State {
  tabs: Tab[];
  activeId: string;
  settings: Settings;
  systemDark: boolean;
  toasts: Toast[];
  dialog: Dialog | null;

  lang(): Lang;
  isDark(): boolean;
  t(key: Key, params?: Record<string, string | number>): string;

  loadSettings(): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  setSystemDark(v: boolean): void;

  newTab(): string;
  activate(id: string): void;
  setWelcomePaths(id: string, paths: Partial<Pick<Tab, "left" | "right">>): void;
  swapTabSides(id: string): void;
  setDirty(id: string, dirty: boolean): void;
  setMode(id: string, mode: ViewMode): void;
  /** Sets the comparison options of a file tab and remembers them for the next comparisons. */
  setDiffOptions(id: string, options: DiffOptions): void;
  closeTab(id: string): Promise<boolean>;
  tryCloseAll(): Promise<boolean>;
  /** Close guard decision of the window: tryCloseAll plus the empty-window and late-tab protections. */
  canCloseWindow(): Promise<boolean>;
  /** Saves every modified file tab. Resolves false if any save failed or was declined. */
  saveAll(): Promise<boolean>;
  openFileCompare(left: string, right: string, replaceId?: string): void;
  openFolderCompare(left: string, right: string, replaceId?: string): void;
  handleRequest(req: OpenRequest, replaceId?: string): void;
  openPair(left: string, right: string, replaceId?: string): Promise<void>;

  toast(text: string, kind?: Toast["kind"]): void;
  dismissToast(id: number): void;
  askDirty(opts: { body: string; discardLabel: string; saveLabel: string | null; title?: string; safeDefault?: boolean }): Promise<DirtyChoice>;
  askConfirm(body: string, options?: { safeDefault?: boolean; okLabel?: string }): Promise<boolean>;
  openSettings(): void;
  closeDialog(): void;
}

let seq = 0;
const nextId = () => `t${++seq}`;
let toastSeq = 0;
let pendingSettingsSave = Promise.resolve();
let savingAll = false;
/** Set while the window close requested by closing the last tab is being decided. */
let closingForLastTab = false;

export async function flushSettingsWrites(): Promise<void> {
  let pending: Promise<void>;
  do {
    pending = pendingSettingsSave;
    await pending;
  } while (pending !== pendingSettingsSave);
}

export function tabTitle(tab: Tab, t: (k: Key) => string): string {
  if (tab.kind === "welcome") return t("tab.welcome");
  const l = basename(tab.left);
  const r = basename(tab.right);
  const pair = l === r ? l : `${l} ↔ ${r}`;
  return tab.kind === "folder" ? `${t("tab.folderPrefix")}: ${pair}` : pair;
}

export const useStore = create<State>((set, get) => ({
  tabs: [],
  activeId: "",
  settings: DEFAULT_SETTINGS,
  systemDark: typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches,
  toasts: [],
  dialog: null,

  lang: () => resolveLang(get().settings.language),
  isDark: () => {
    const th = get().settings.theme;
    return th === "dark" || (th === "system" && get().systemDark);
  },
  t: (key, params) => translate(get().lang(), key, params),

  async loadSettings() {
    try {
      const save = pendingSettingsSave;
      await save;
      const settings = await api.getSettings();
      const merged = { ...DEFAULT_SETTINGS, ...settings };
      if (save === pendingSettingsSave && JSON.stringify(get().settings) !== JSON.stringify(merged)) {
        set({ settings: merged });
      }
    } catch (e) {
      get().toast(errorMessage(e), "error");
    }
  },
  async updateSettings(patch) {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    // Save patches in selection order so a slower write cannot restore an older choice.
    pendingSettingsSave = pendingSettingsSave.then(async () => {
      try {
        await api.setSettings(patch);
      } catch (e) {
        get().toast(errorMessage(e), "error");
      }
    });
    await pendingSettingsSave;
  },
  setSystemDark: (v) => set({ systemDark: v }),

  newTab() {
    const id = nextId();
    set((s) => ({ tabs: [...s.tabs, { id, kind: "welcome", left: "", right: "" }], activeId: id }));
    return id;
  },
  activate: (id) => set({ activeId: id }),
  setWelcomePaths: (id, paths) =>
    set((s) => ({
      tabs: s.tabs.map((tab) => tab.id === id && tab.kind === "welcome" ? { ...tab, ...paths } : tab),
    })),
  swapTabSides: (id) =>
    set((s) => ({
      tabs: s.tabs.map((tab) => {
        if (tab.id !== id) return tab;
        if (tab.kind === "file") return { ...tab, left: tab.right, right: tab.left, dirty: false };
        return { ...tab, left: tab.right, right: tab.left };
      }),
    })),
  setDirty: (id, dirty) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && t.kind === "file" && t.dirty !== dirty ? { ...t, dirty } : t)),
    })),
  setMode: (id, mode) => {
    if (!get().tabs.some((tab) => tab.id === id && tab.kind === "file")) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === "file" ? { ...t, mode } : t)) }));
    void get().updateSettings({ fileViewMode: mode });
  },

  setDiffOptions: (id, options) => {
    if (!get().tabs.some((tab) => tab.id === id && tab.kind === "file")) return;
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === "file" ? { ...t, options } : t)) }));
    void get().updateSettings({ ...options });
  },

  async closeTab(id) {
    if (get().dialog || savingAll || fileTabHandles.get(id)?.isSaving()) return false;
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab) return true;
    if (!canCloseTab(get().tabs, tab)) return false;
    if (isDirtyFileTab(tab)) {
      const choice = await get().askDirty({
        body: get().t("dirty.tabBody", { name: tabTitle(tab, get().t) }),
        discardLabel: get().t("dirty.discard"),
        saveLabel: fileTabHandles.has(id) ? get().t("dirty.save") : null,
      });
      if (choice === "cancel") return false;
      if (choice === "save") {
        const ok = await fileTabHandles.get(id)?.save();
        if (!ok || isDirtyFileTab(tab)) return false;
      }
    }
    fileTabHandles.delete(id);
    recompareHandles.delete(id);
    const closesWindow = inTauri && get().tabs.length === 1;
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      if (tabs.length === 0) {
        // In the app the window closes with its last tab: leave the tabs empty meanwhile.
        if (closesWindow) return { tabs, activeId: "" };
        const welcome: Tab = { id: nextId(), kind: "welcome", left: "", right: "" };
        return { tabs: [welcome], activeId: welcome.id };
      }
      let activeId = s.activeId;
      if (activeId === id) activeId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? "";
      return { tabs, activeId };
    });
    if (closesWindow) {
      closingForLastTab = true;
      if (!(await closeWindow())) {
        // The window could not be closed: never leave it empty.
        closingForLastTab = false;
        if (get().tabs.length === 0) get().newTab();
      }
    }
    return true;
  },

  async canCloseWindow() {
    const ok = await get().tryCloseAll();
    const wasClosingForLastTab = closingForLastTab;
    closingForLastTab = false;
    // A request that opened a tab after the last one was closed must not be dropped.
    if (ok && wasClosingForLastTab && get().tabs.length > 0) return false;
    // A declined close must not leave an empty window.
    if (!ok && get().tabs.length === 0) get().newTab();
    return ok;
  },

  async tryCloseAll() {
    if (get().dialog || anySaving()) return false;
    await pendingSettingsSave;
    if (get().dialog || anySaving()) return false;
    const dirty = get().tabs.filter(isDirtyFileTab);
    if (dirty.length > 0) {
      const choice = await get().askDirty({
        body: get().t("dirty.windowBody", { n: dirty.length }),
        discardLabel: get().t("dirty.discardClose"),
        saveLabel: get().t("dirty.saveAll"),
      });
      if (choice === "cancel") return false;
      if (choice === "save") return (await get().saveAll()) && !get().tabs.some(isDirtyFileTab);
    }
    return true;
  },

  async saveAll() {
    if (get().dialog || anySaving()) return false;
    savingAll = true;
    try {
      for (const tab of get().tabs) {
        if (!isDirtyFileTab(tab)) continue;
        const handle = fileTabHandles.get(tab.id);
        if (!handle) continue;
        if (!(await handle.save())) return false;
      }
      return !get().tabs.some(isDirtyFileTab);
    } finally {
      savingAll = false;
    }
  },

  openFileCompare(left, right, replaceId) {
    const existing = get().tabs.find((t) => t.kind === "file" && t.left === left && t.right === right);
    if (existing) return set({ activeId: existing.id });
    const tab: Tab = { id: nextId(), kind: "file", left, right, dirty: false, mode: get().settings.fileViewMode, options: diffOptionsOf(get().settings) };
    set((s) => placeTab(s, tab, replaceId));
  },
  openFolderCompare(left, right, replaceId) {
    const tab: Tab = { id: nextId(), kind: "folder", left, right };
    set((s) => placeTab(s, tab, replaceId));
  },

  handleRequest(req, replaceId) {
    const { t } = get();
    switch (req.kind) {
      case "file":
      case "folder":
        // Opens from the UI, CLI and shell menus end here and are recorded. Files opened from inside a
        // folder comparison are intentionally not. History is best effort, never blocking.
        void api.recordRecent(req.kind, req.left, req.right).catch(() => {});
        return req.kind === "file"
          ? get().openFileCompare(req.left, req.right, replaceId)
          : get().openFolderCompare(req.left, req.right, replaceId);
      case "mismatch":
        return get().toast(t("open.mismatch"), "error");
      case "missing":
        return get().toast(t("open.missing"), "error");
      case "single": {
        const id = replaceId ?? get().newTab();
        get().setWelcomePaths(id, { left: req.left });
      }
    }
  },

  async openPair(left, right, replaceId) {
    if (!left.trim() || !right.trim()) return get().toast(get().t("open.needTwo"), "error");
    try {
      const request = await api.classifyPaths(left, right);
      if (inTauri && request.kind === "folder") {
        await pendingSettingsSave;
        await api.openFolderWindow(request.left, request.right);
      } else {
        get().handleRequest(request, replaceId);
      }
    } catch (e) {
      get().toast(errorMessage(e), "error");
    }
  },

  toast(text, kind = "info") {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => get().dismissToast(id), kind === "error" ? 8000 : 2500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),

  askDirty: (o) => {
    if (get().dialog) return Promise.resolve("cancel");
    return new Promise((resolve) =>
      set({
        dialog: {
          kind: "dirty",
          title: o.title ?? get().t("dirty.title"),
          body: o.body,
          discardLabel: o.discardLabel,
          saveLabel: o.saveLabel,
          safeDefault: o.safeDefault,
          resolve: (c) => {
            set({ dialog: null });
            resolve(c);
          },
        },
      }),
    );
  },
  askConfirm: (body, options) => {
    if (get().dialog) return Promise.resolve(false);
    return new Promise((resolve) =>
      set({
        dialog: {
          kind: "confirm",
          body,
          ...options,
          resolve: (ok) => {
            set({ dialog: null });
            resolve(ok);
          },
        },
      }),
    );
  },
  openSettings: () => {
    if (!get().dialog) set({ dialog: { kind: "settings" } });
  },
  closeDialog: () => {
    const dialog = get().dialog;
    if (dialog?.kind === "dirty") dialog.resolve("cancel");
    else if (dialog?.kind === "confirm") dialog.resolve(false);
    else if (dialog) set({ dialog: null });
  },
}));

function placeTab(s: State, tab: Tab, replaceId?: string): Partial<State> {
  const target = replaceId ? s.tabs.find((t) => t.id === replaceId && t.kind === "welcome") : undefined;
  if (target) return { tabs: s.tabs.map((t) => (t.id === target.id ? tab : t)), activeId: tab.id };
  // Reuse an untouched start tab instead of piling up empty tabs.
  const empty = s.tabs.length === 1 && s.tabs[0].kind === "welcome" && !s.tabs[0].left && !s.tabs[0].right;
  if (empty) return { tabs: [tab], activeId: tab.id };
  return { tabs: [...s.tabs, tab], activeId: tab.id };
}
