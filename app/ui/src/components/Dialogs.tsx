import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "../store";
import type { Settings } from "../ipc/types";
import styles from "./Dialogs.module.css";
import { FinderSettings } from "./FinderSettings";
import { UpdateSettings, useUpdateInProgress } from "./UpdateSettings";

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
  const updating = useUpdateInProgress();
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    if (!dialog || updating || !element.current) return;
    const modal = element.current;
    const opener = document.activeElement;
    modal.showModal();
    modal.querySelector<HTMLElement>('[data-initial-focus="true"]')?.focus();
    return () => {
      modal.close();
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus();
      }
    };
  }, [dialog, updating]);

  const cycleFocus = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;
    const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex]"))
      .filter((control) => control.tabIndex >= 0 && !control.matches(":disabled") && control.getClientRects().length > 0);
    const first = controls[0];
    const last = controls.at(-1);
    const from = e.shiftKey ? first : last;
    const to = e.shiftKey ? last : first;
    if (e.target === from && to) {
      e.preventDefault();
      to.focus();
    }
  };

  return (
    <dialog ref={element} className={`${styles.dialog} ${styles.modal}`} aria-labelledby={titleId} onKeyDown={cycleFocus} onCancel={(e) => {
      e.preventDefault();
      close();
    }}>
      {dialog?.kind === "dirty" && (
        <>
          <h2 id={titleId}>{dialog.title}</h2>
          <p>{dialog.body}</p>
          <div className={styles.actions}>
            <button className="btn" data-initial-focus={dialog.safeDefault || !dialog.saveLabel} onClick={() => dialog.resolve("cancel")}>{t("dirty.cancel")}</button>
            <button className="btn" onClick={() => dialog.resolve("discard")}>{dialog.discardLabel}</button>
            {dialog.saveLabel && (
              <button className="btn primary" data-initial-focus={!dialog.safeDefault} onClick={() => dialog.resolve("save")}>{dialog.saveLabel}</button>
            )}
          </div>
        </>
      )}
      {dialog?.kind === "confirm" && (
        <>
          <p id={titleId}>{dialog.body}</p>
          <div className={styles.actions}>
            <button className="btn" data-initial-focus={dialog.safeDefault} onClick={() => dialog.resolve(false)}>{t("common.cancel")}</button>
            <button className="btn primary" data-initial-focus={!dialog.safeDefault} onClick={() => dialog.resolve(true)}>{dialog.okLabel ?? t("common.ok")}</button>
          </div>
        </>
      )}
      {dialog?.kind === "settings" && <SettingsPanel titleId={titleId} />}
    </dialog>
  );
}

function SettingsPanel({ titleId }: { titleId: string }) {
  const settings = useStore((s) => s.settings);
  const update = useStore((s) => s.updateSettings);
  const close = useStore((s) => s.closeDialog);
  const t = useStore((s) => s.t);
  const id = useId();
  const [exclude, setExclude] = useState(settings.excludeNames.join(", "));

  const commitExclude = () =>
    void update({ excludeNames: exclude.split(",").map((x) => x.trim()).filter(Boolean) });

  return (
    <>
      <h2 id={titleId}>{t("settings.title")}</h2>
      <div className={styles.form}>
        <label htmlFor={`${id}-theme`}>{t("settings.theme")}</label>
        <select id={`${id}-theme`} className="select" value={settings.theme} onChange={(e) => void update({ theme: e.target.value as Settings["theme"] })}>
          <option value="system">{t("settings.theme.system")}</option>
          <option value="light">{t("settings.theme.light")}</option>
          <option value="dark">{t("settings.theme.dark")}</option>
        </select>
        <label htmlFor={`${id}-diff-tone`}>{t("settings.diffLineTone")}</label>
        <select id={`${id}-diff-tone`} className="select" value={settings.diffLineTone} onChange={(e) => void update({ diffLineTone: e.target.value as Settings["diffLineTone"] })}>
          <option value="soft">{t("settings.diffLineTone.soft")}</option>
          <option value="vivid">{t("settings.diffLineTone.vivid")}</option>
          <option value="minimal">{t("settings.diffLineTone.minimal")}</option>
        </select>
        <label htmlFor={`${id}-language`}>{t("settings.language")}</label>
        <select id={`${id}-language`} className="select" value={settings.language} onChange={(e) => void update({ language: e.target.value as Settings["language"] })}>
          <option value="system">{t("settings.language.system")}</option>
          <option value="ko">한국어</option>
          <option value="en">English</option>
        </select>
        <label htmlFor={`${id}-font-size`}>{t("settings.fontSize")}</label>
        <input id={`${id}-font-size`} className="input" type="number" min={9} max={28} value={settings.fontSize}
          onChange={(e) => void update({ fontSize: clamp(+e.target.value, 9, 28) })} />
        <label htmlFor={`${id}-collapse`}>{t("settings.collapse")}</label>
        <input id={`${id}-collapse`} className="input" type="number" min={3} max={1000} value={settings.collapseMinLines}
          onChange={(e) => void update({ collapseMinLines: clamp(+e.target.value, 3, 1000) })} />
        <label htmlFor={`${id}-exclude`}>{t("settings.exclude")}</label>
        <input
          id={`${id}-exclude`}
          className="input"
          value={exclude}
          onChange={(e) => setExclude(e.target.value)}
          onBlur={commitExclude}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) commitExclude();
          }}
        />
      </div>
      <FinderSettings />
      <UpdateSettings />
      <div className={styles.actions}>
        <button className="btn" onClick={() => { commitExclude(); close(); }}>{t("common.close")}</button>
      </div>
    </>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
