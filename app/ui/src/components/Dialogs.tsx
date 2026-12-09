import { useEffect, useState } from "react";
import { useStore } from "../store";
import type { Settings } from "../ipc/types";
import styles from "./Dialogs.module.css";
import { FinderSettings } from "./FinderSettings";
import { UpdateSettings } from "./UpdateSettings";

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className={styles.toasts} aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className={`${styles.toast} ${x.kind === "error" ? styles.error : ""}`} onClick={() => dismiss(x.id)}>
          {x.text}
        </div>
      ))}
    </div>
  );
}

export function DialogHost() {
  const dialog = useStore((s) => s.dialog);
  const t = useStore((s) => s.t);
  const close = useStore((s) => s.closeDialog);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (dialog.kind === "dirty") dialog.resolve("cancel");
      else if (dialog.kind === "confirm") dialog.resolve(false);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, close]);

  if (!dialog) return null;
  return (
    <div className={styles.backdrop}>
      <div className={styles.dialog} role="dialog" aria-modal="true">
        {dialog.kind === "dirty" && (
          <>
            <h2>{dialog.title}</h2>
            <p>{dialog.body}</p>
            <div className={styles.actions}>
              <button className="btn" autoFocus={dialog.safeDefault} onClick={() => dialog.resolve("cancel")}>{t("dirty.cancel")}</button>
              <button className="btn" onClick={() => dialog.resolve("discard")}>{dialog.discardLabel}</button>
              {dialog.saveLabel && (
                <button className="btn primary" autoFocus={!dialog.safeDefault} onClick={() => dialog.resolve("save")}>{dialog.saveLabel}</button>
              )}
            </div>
          </>
        )}
        {dialog.kind === "confirm" && (
          <>
            <p>{dialog.body}</p>
            <div className={styles.actions}>
              <button className="btn" autoFocus={dialog.safeDefault} onClick={() => dialog.resolve(false)}>{t("common.cancel")}</button>
              <button className="btn primary" autoFocus={!dialog.safeDefault} onClick={() => dialog.resolve(true)}>{dialog.okLabel ?? t("common.ok")}</button>
            </div>
          </>
        )}
        {dialog.kind === "settings" && <SettingsPanel />}
      </div>
    </div>
  );
}

function SettingsPanel() {
  const settings = useStore((s) => s.settings);
  const update = useStore((s) => s.updateSettings);
  const close = useStore((s) => s.closeDialog);
  const t = useStore((s) => s.t);
  const [exclude, setExclude] = useState(settings.excludeNames.join(", "));

  const commitExclude = () =>
    void update({ excludeNames: exclude.split(",").map((x) => x.trim()).filter(Boolean) });

  return (
    <>
      <h2>{t("settings.title")}</h2>
      <div className={styles.form}>
        <label>{t("settings.theme")}</label>
        <select className="select" value={settings.theme} onChange={(e) => void update({ theme: e.target.value as Settings["theme"] })}>
          <option value="system">{t("settings.theme.system")}</option>
          <option value="light">{t("settings.theme.light")}</option>
          <option value="dark">{t("settings.theme.dark")}</option>
        </select>
        <label>{t("settings.language")}</label>
        <select className="select" value={settings.language} onChange={(e) => void update({ language: e.target.value as Settings["language"] })}>
          <option value="system">{t("settings.language.system")}</option>
          <option value="ko">한국어</option>
          <option value="en">English</option>
        </select>
        <label>{t("settings.fontSize")}</label>
        <input className="input" type="number" min={9} max={28} value={settings.fontSize}
          onChange={(e) => void update({ fontSize: clamp(+e.target.value, 9, 28) })} />
        <label>{t("settings.collapse")}</label>
        <input className="input" type="number" min={3} max={1000} value={settings.collapseMinLines}
          onChange={(e) => void update({ collapseMinLines: clamp(+e.target.value, 3, 1000) })} />
        <label>{t("settings.exclude")}</label>
        <input className="input" value={exclude} onChange={(e) => setExclude(e.target.value)} onBlur={commitExclude} />
      </div>
      <FinderSettings />
      <UpdateSettings />
      <div className={styles.actions}>
        <button className="btn primary" onClick={() => { commitExclude(); close(); }}>{t("common.close")}</button>
      </div>
    </>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
