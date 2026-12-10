import { useEffect, useState } from "react";
import { create } from "zustand";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../ipc/api";
import { flushSettingsWrites, useStore } from "../store";
import styles from "./Dialogs.module.css";
import { hasPendingEdits } from "./updateSafety";

type Status = "idle" | "checking" | "available" | "current" | "error" | "installing" | "dirty" | "other";
const useUpdate = create<{ status: Status; available: string | null; error: string; selfUpdate: boolean }>(() => ({
  status: "idle",
  available: null,
  error: "",
  selfUpdate: true,
}));

export const useUpdateInProgress = () => useUpdate((state) => state.status === "installing");

export async function startUpdateCheck(manual: boolean) {
  if (!inTauri || ["checking", "installing"].includes(useUpdate.getState().status)) return;
  useUpdate.setState({ status: "checking", error: "", available: null });
  try {
    const available = await invoke<string | null>("check_update");
    const selfUpdate = available ? await invoke<boolean>("can_self_update") : true;
    useUpdate.setState({ status: available ? "available" : "current", available, selfUpdate });
  } catch (error) {
    useUpdate.setState({ status: "error", error: String(error) });
    if (!manual) console.error("Update check failed", error);
  }
}

export async function installUpdate() {
  const { status, available } = useUpdate.getState();
  if (!available || status === "installing" || status === "checking") return;
  if (hasPendingEdits()) {
    useUpdate.setState({ status: "dirty" });
    return;
  }
  useUpdate.setState({ status: "installing", error: "" });
  try {
    if (!(await invoke<boolean>("download_update"))) {
      useUpdate.setState({ status: "other" });
      return;
    }
    await flushSettingsWrites();
    if (hasPendingEdits()) {
      useUpdate.setState({ status: "dirty" });
      return;
    }
    const installed = await invoke<boolean>("install_update");
    useUpdate.setState(installed ? { status: "current", available: null } : { status: "other" });
  } catch (error) {
    useUpdate.setState({ status: "error", error: String(error) });
  }
}

export function UpdateSettings() {
  const t = useStore((s) => s.t);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const { status, available, error, selfUpdate } = useUpdate();
  const [version, setVersion] = useState("");
  useEffect(() => { if (inTauri) void getVersion().then(setVersion).catch(console.error); }, []);
  return <section className={styles.section}>
    <h3 className={styles.sectionTitle}>{t("update.title")}</h3>
    <p className={styles.sectionMeta}>{t("update.installed")}: {version || "—"}</p>
    <label className={styles.checkRow}>
      <input type="checkbox" checked={settings.autoCheckUpdates} onChange={(e) => void updateSettings({ autoCheckUpdates: e.target.checked })} />
      {t("update.auto")}
    </label>
    <div className={styles.sectionRow}>
      <button className="btn" disabled={!inTauri || status === "checking" || status === "installing"} onClick={() => void startUpdateCheck(true)}>{t("update.check")}</button>
    </div>
    {status === "checking" && <p role="status" className={styles.sectionHint}>{t("update.checking")}</p>}
    {status === "current" && <p role="status" className={styles.sectionHint}>{t("update.current")}</p>}
    {status === "error" && <p role="alert" className={styles.sectionAlert}>{t("update.error")} {error}</p>}
    {available && !selfUpdate && <>
      <p className={styles.sectionHint}>{t("update.available", { version: available })}</p>
      <div className={styles.sectionRow}>
        <span className={styles.sectionHint}>{t("update.package")}</span>
        <button className="btn" onClick={() => void invoke("open_releases_page").catch((e) => useUpdate.setState({ status: "error", error: String(e) }))}>{t("update.releases")}</button>
      </div>
    </>}
    {available && selfUpdate && (
      <div className={styles.sectionRow}>
        <span>{t("update.available", { version: available })}</span>
        <button className="btn primary" disabled={status === "checking" || status === "installing"} onClick={() => void installUpdate()}>{t("update.install")}</button>
      </div>
    )}
    {status === "dirty" && <p role="alert" className={styles.sectionAlert}>{t("update.dirty")}</p>}
    {status === "other" && <p role="alert" className={styles.sectionAlert}>{t("update.other")}</p>}
  </section>;
}

export function UpdateOverlay() {
  const updating = useUpdateInProgress();
  const t = useStore((s) => s.t);
  if (!updating) return null;
  return <div className={styles.backdrop}><div className={styles.dialog} role="dialog" aria-modal="true" aria-label={t("update.title")}><p role="status">{t("update.installing")}</p></div></div>;
}
