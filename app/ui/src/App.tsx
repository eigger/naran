import { useEffect, useRef } from "react";
import { hasForeignMod, isMod } from "./platform";
import { api, events, guardWindowClose, inTauri } from "./ipc/api";
import { dispatchFolderEvent } from "./folder/registry";
import { recompareHandles, useStore, tabTitle } from "./store";
import { TabBar } from "./components/TabBar";
import { Welcome } from "./components/Welcome";
import { FileTab } from "./components/FileTab";
import { FolderTab } from "./components/FolderTab";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { DialogHost, Toasts } from "./components/Dialogs";
import styles from "./App.module.css";
import { startUpdateCheck, UpdateOverlay, useUpdateInProgress } from "./components/UpdateSettings";

export function App() {
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const theme = useStore((s) => s.settings.theme);
  const diffLineTone = useStore((s) => s.settings.diffLineTone);
  const language = useStore((s) => s.settings.language);
  const systemDark = useStore((s) => s.systemDark);
  const lang = useStore((s) => s.lang());
  const t = useStore((s) => s.t);
  const updating = useUpdateInProgress();
  const initialTheme = useRef(theme);

  // Theme: follow the system unless overridden.
  useEffect(() => {
    const dark = theme === "dark" || (theme === "system" && systemDark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [theme, systemDark]);
  useEffect(() => {
    document.documentElement.dataset.diffTone = diffLineTone;
  }, [diffLineTone]);
  useEffect(() => {
    if (initialTheme.current === theme) return;
    initialTheme.current = theme;
    if (inTauri) {
      void import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          await getCurrentWindow().setTheme(theme === "system" ? null : theme);
          if (theme === "system") useStore.getState().setSystemDark(window.matchMedia("(prefers-color-scheme: dark)").matches);
        })
        .catch((error) => console.error("Could not apply the window theme", error));
    }
  }, [theme]);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = (e: MediaQueryListEvent) => useStore.getState().setSystemDark(e.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang, language]);

  // Window title follows the active tab.
  useEffect(() => {
    const tab = tabs.find((x) => x.id === activeId);
    const title = tab ? `${tabTitle(tab, t)} - Naran` : "Naran";
    document.title = title;
    if (inTauri) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title));
    }
  }, [tabs, activeId, t]);

  // Startup: initial CLI request, forwarded requests, folder events, close guard.
  useEffect(() => {
    const unlisten: Array<() => void> = [];
    let disposed = false;
    const keep = (p: Promise<() => void>) => p.then((u) => (disposed ? u() : void unlisten.push(u)));

    void (async () => {
      // A reloaded webview starts numbering its watch calls again: drop the old registrations.
      await api.clearFileWatches().catch(() => {});
      if (useStore.getState().settings.autoCheckUpdates) void startUpdateCheck(false);
      // The listener must be registered BEFORE taking the queued requests: the backend queues
      // requests until `take_initial_requests`, then emits events, so none can fall in between.
      await keep(events.onOpenRequest((r) => {
        void useStore.getState().loadSettings().then(() => useStore.getState().handleRequest(r));
      }));
      const initial = await api.takeInitialRequests();
      for (const r of initial) useStore.getState().handleRequest(r);
      if (useStore.getState().tabs.length === 0) useStore.getState().newTab();
    })();

    keep(events.onFolderResult((e) => dispatchFolderEvent(e)));
    keep(events.onFolderProgress((p) => dispatchFolderEvent({ ...p, type: "progress" })));
    keep(guardWindowClose(async () => {
      const ok = await useStore.getState().tryCloseAll();
      // A declined close after the last tab was removed must not leave an empty window.
      if (!ok && useStore.getState().tabs.length === 0) useStore.getState().newTab();
      return ok;
    }));
    const onFocus = () => {
      if (!useStore.getState().dialog) void useStore.getState().loadSettings();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      unlisten.forEach((u) => u());
    };
  }, []);

  // Global shortcuts that are not specific to a compare view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (e.defaultPrevented || e.isComposing || s.dialog || updating) return;
      if (isMod(e) && !hasForeignMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        s.newTab();
      } else if (isMod(e) && !hasForeignMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        if (s.activeId) void s.closeTab(s.activeId);
      } else if (e.key === "Escape" && !e.repeat && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        const activeTab = s.tabs.find((tab) => tab.id === s.activeId);
        if (activeTab?.kind !== "file") return;
        e.preventDefault();
        void s.closeTab(activeTab.id);
      } else if (e.key === "F5" && !e.shiftKey && !e.altKey && !hasForeignMod(e)) {
        // F5 and Ctrl+F5 (Cmd+F5 on macOS) recompare the active tab.
        e.preventDefault();
        recompareHandles.get(s.activeId)?.();
      } else if (isMod(e) && !hasForeignMod(e) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void s.saveAll();
      } else if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        const i = s.tabs.findIndex((x) => x.id === s.activeId);
        const n = s.tabs.length;
        if (n > 1) s.activate(s.tabs[(i + (e.shiftKey ? n - 1 : 1)) % n].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [updating]);

  return (
    <>
      <div className={styles.app} inert={updating}>
        <TabBar />
        <main className={styles.main}>
          {tabs.map((tab) => (
            <section key={tab.id} id={`panel-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`} className={styles.pane} hidden={tab.id !== activeId}>
              {tab.kind === "welcome" && tab.id === activeId && <Welcome tab={tab} />}
              {tab.kind === "file" && <ErrorBoundary tabId={tab.id}><FileTab tab={tab} active={tab.id === activeId} /></ErrorBoundary>}
              {tab.kind === "folder" && <ErrorBoundary tabId={tab.id}><FolderTab tab={tab} /></ErrorBoundary>}
            </section>
          ))}
        </main>
        <DialogHost />
        <Toasts />
      </div>
      <UpdateOverlay />
    </>
  );
}
