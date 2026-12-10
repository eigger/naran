import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useStore } from "./store";
import { api, inTauri } from "./ipc/api";

function RevealWindow() {
  useLayoutEffect(() => {
    if (inTauri) {
      void api.showReadyWindow(useStore.getState().isDark())
        .catch((error) => console.error("Could not show the window", error));
    }
  }, []);
  return null;
}

async function start() {
  // Resolve persisted settings before the first React render, including the failure fallback.
  await useStore.getState().loadSettings();
  const { settings } = useStore.getState();
  if (inTauri) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setTheme(settings.theme === "system" ? null : settings.theme);
    } catch (error) { console.error("Could not apply the window theme", error); }
  }
  if (settings.theme === "system") useStore.getState().setSystemDark(window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = useStore.getState().isDark() ? "dark" : "light";
  document.documentElement.dataset.diffTone = settings.diffLineTone;
  createRoot(document.getElementById("root")!).render(
    // StrictMode is off: tabs own imperative editor instances and backend jobs.
    <><ErrorBoundary><App /></ErrorBoundary><RevealWindow /></>,
  );
}
void start();
