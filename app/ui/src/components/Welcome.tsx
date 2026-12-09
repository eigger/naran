import { useEffect, useRef, useState } from "react";
import { onFileDrop, pickPath } from "../ipc/api";
import { useStore, type Tab } from "../store";
import styles from "./Welcome.module.css";

type Props = { tab: Extract<Tab, { kind: "welcome" }> };

export function Welcome({ tab }: Props) {
  const t = useStore((s) => s.t);
  const openPair = useStore((s) => s.openPair);
  const [left, setLeft] = useState(tab.left);
  const [right, setRight] = useState(tab.right);
  const [over, setOver] = useState(false);
  const leftRef = useRef(left);
  const rightRef = useRef(right);
  leftRef.current = left;
  rightRef.current = right;

  // A single path forwarded from the command line pre-fills the left side.
  useEffect(() => {
    if (tab.left) setLeft(tab.left);
  }, [tab.left]);

  // OS drag and drop: two paths fill both sides, one path fills the first empty side.
  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    void onFileDrop((ev) => {
      if (ev.type !== "drop") return setOver(ev.type === "over");
      setOver(false);
      const paths = ev.paths;
      if (paths.length >= 2) {
        setLeft(paths[0]);
        setRight(paths[1]);
      } else if (paths.length === 1) {
        if (!leftRef.current) setLeft(paths[0]);
        else setRight(paths[0]);
      }
    }).then((u) => (disposed ? u() : (off = u)));
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  const browse = async (side: "left" | "right", directory: boolean) => {
    const p = await pickPath(directory);
    if (p) (side === "left" ? setLeft : setRight)(p);
  };

  const go = () => void openPair(left.trim(), right.trim(), tab.id);

  const row = (side: "left" | "right", value: string, set: (v: string) => void) => (
    <div className={styles.row}>
      <label className={styles.label}>{t(side === "left" ? "welcome.left" : "welcome.right")}</label>
      <input
        className={`input ${styles.path}`}
        value={value}
        placeholder={t("welcome.placeholder")}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && go()}
        spellCheck={false}
      />
      <button className="btn" onClick={() => void browse(side, false)}>{t("welcome.browseFile")}</button>
      <button className="btn" onClick={() => void browse(side, true)}>{t("welcome.browseFolder")}</button>
    </div>
  );

  // In Tauri the highlight comes from onFileDrop above; the DOM handlers only serve the plain
  // browser preview (they never fire inside the Tauri webview).
  return (
    <div
      className={`${styles.root} ${over ? styles.over : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
      }}
    >
      <div className={styles.card}>
        <h1>{t("welcome.title")}</h1>
        <p className="muted">{t("welcome.subtitle")}</p>
        {row("left", left, setLeft)}
        {row("right", right, setRight)}
        <div className={styles.actions}>
          <button className="btn primary" onClick={go} disabled={!left.trim() || !right.trim()}>
            {t("welcome.compare")}
          </button>
        </div>
        <p className={`muted ${styles.recent}`}>{t("welcome.recent")}</p>
      </div>
    </div>
  );
}
