import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../ipc/api";
import { isMac } from "../platform";
import { useStore } from "../store";
import styles from "./Dialogs.module.css";

/** macOS only: installs or removes the Finder Quick Action ("Compare with Naran"). */
export function FinderSettings() {
  const t = useStore((s) => s.t);
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enabled = isMac && inTauri;

  const refresh = useCallback(async () => {
    try {
      setInstalled((await invoke<{ installed: boolean }>("finder_action_status")).installed);
    } catch (e) {
      setInstalled(false);
      console.error("Finder status failed", e);
    }
  }, []);
  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);

  if (!enabled) return null;

  const run = async (command: "install_finder_action" | "uninstall_finder_action") => {
    setBusy(true);
    setError("");
    try {
      await invoke(command, { language: useStore.getState().lang() });
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return <section className={styles.section}>
    <h3 className={styles.sectionTitle}>{t("finder.title")}</h3>
    {installed !== null && <p role="status" className={styles.sectionMeta}>{installed ? t("finder.installed") : t("finder.notInstalled")}</p>}
    <div className={styles.sectionRow}>
      <button className="btn" disabled={busy || installed === null} onClick={() => void run("install_finder_action")}>
        {installed ? t("finder.reinstall") : t("finder.install")}
      </button>
      <button className="btn" disabled={busy || !installed} onClick={() => void run("uninstall_finder_action")}>{t("finder.remove")}</button>
    </div>
    {error && <p role="alert" className={styles.sectionAlert}>{t("finder.error")} {error}</p>}
    <p className={styles.sectionHint}>{t("finder.hint")}</p>
  </section>;
}
