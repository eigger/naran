import { useEffect, useRef, useState } from "react";
import { api, onFileDrop, pickPath } from "../ipc/api";
import type { RecentEntry, RecentItem } from "../ipc/types";
import { useStore, type Tab } from "../store";
import { basename, relativeTime, shortenPath } from "../util";
import { IconClose, IconFile, IconFolder, IconSwap } from "./Icons";
import styles from "./Welcome.module.css";

type Props = { tab: Extract<Tab, { kind: "welcome" }> };

export function Welcome({ tab }: Props) {
  const { id, left, right } = tab;
  const t = useStore((s) => s.t);
  const openPair = useStore((s) => s.openPair);
  const askConfirm = useStore((s) => s.askConfirm);
  const lang = useStore((s) => s.lang());
  const toast = useStore((s) => s.toast);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const leftInput = useRef<HTMLInputElement>(null);
  // Guards against stale responses: bumped by every load and every local change.
  const recentSeq = useRef(0);
  const lastLoad = useRef(0);
  // Only loads bump this: the existence results of a superseded load are dropped.
  const loadSeq = useRef(0);
  // Last known existence per entry, so a reload does not flash every entry as present.
  const missingByKey = useRef(new Map<string, boolean>());
  // Pending remove/clear writes, so a reload never reads the file before they land.
  const recentWrites = useRef<Promise<unknown>>(Promise.resolve());
  const setPaths = useStore((s) => s.setWelcomePaths);
  const swapTabSides = useStore((s) => s.swapTabSides);
  const [over, setOver] = useState(false);

  // OS drag and drop: two paths fill both sides, one path fills the first empty side.
  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    void onFileDrop((ev) => {
      const state = useStore.getState();
      if (disposed || state.activeId !== id) return;
      if (ev.type !== "drop") return setOver(ev.type === "over");
      setOver(false);
      const paths = ev.paths;
      if (paths.length >= 2) {
        setPaths(id, { left: paths[0], right: paths[1] });
      } else if (paths.length === 1) {
        const current = state.tabs.find((tab) => tab.id === id);
        setPaths(id, current?.left ? { right: paths[0] } : { left: paths[0] });
      }
    }).then((u) => (disposed ? u() : (off = u)));
    return () => {
      disposed = true;
      off?.();
    };
  }, [id, setPaths]);

  // Reload the history on mount and whenever the window regains focus (a folder comparison opens
  // in its own window, which records its entry there).
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const seq = ++recentSeq.current;
      const gen = ++loadSeq.current;
      const keyOf = (e: RecentEntry) => `${e.kind}|${e.left}|${e.right}`;
      lastLoad.current = Date.now();
      try {
        await recentWrites.current;
        const entries: RecentEntry[] = await api.getRecent();
        if (!alive || seq !== recentSeq.current) return;
        setRecent(entries.map((e) => ({ ...e, missing: missingByKey.current.get(keyOf(e)) ?? false })));
        // Existence is checked after the list is visible: a slow drive must not delay it.
        const paths = entries.flatMap((e) => [e.left, e.right]);
        const exists = await api.pathsExist(paths);
        if (!alive || gen !== loadSeq.current) return;
        // Merge by key: entries removed meanwhile simply do not match any more.
        const next = new Map<string, boolean>();
        entries.forEach((e, i) => next.set(keyOf(e), !(exists[2 * i] && exists[2 * i + 1])));
        missingByKey.current = next;
        setRecent((list) => list.map((item) => ({ ...item, missing: next.get(keyOf(item)) ?? item.missing })));
      } catch {
        /* history is best effort */
      }
    };
    const onFocus = () => {
      if (Date.now() - lastLoad.current > 400) void load();
    };
    void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const openRecent = (item: RecentItem) => {
    if (item.missing) {
      toast(`${t("recent.missing")}: ${basename(item.left)} ↔ ${basename(item.right)}`, "error");
      return;
    }
    void openPair(item.left, item.right, tab.id);
  };
  const removeRecent = (item: RecentItem) => {
    recentSeq.current++;
    setRecent((list) => list.filter((x) => x !== item));
    recentWrites.current = recentWrites.current
      .then(() => api.removeRecent(item.kind, item.left, item.right))
      .catch(() => {});
  };
  const clearRecent = async () => {
    if (!(await askConfirm(t("recent.confirmClear"), { safeDefault: true, okLabel: t("recent.clearOk") }))) return;
    recentSeq.current++;
    setRecent([]);
    recentWrites.current = recentWrites.current.then(() => api.clearRecent()).catch(() => {});
    // The focused "clear" button disappears with the list; keep keyboard focus in the form.
    requestAnimationFrame(() => leftInput.current?.focus());
  };

  const browse = async (side: "left" | "right", directory: boolean) => {
    const p = await pickPath(directory);
    if (p) setPaths(id, { [side]: p });
  };

  const go = () => void openPair(left.trim(), right.trim(), tab.id);

  const row = (side: "left" | "right", value: string) => (
    <div className={styles.row}>
      <label htmlFor={`${id}-${side}`} className={styles.label}>{t(side === "left" ? "welcome.left" : "welcome.right")}</label>
      <input
        id={`${id}-${side}`}
        ref={side === "left" ? leftInput : undefined}
        className={`input ${styles.path}`}
        value={value}
        placeholder={t("welcome.placeholder")}
        onChange={(e) => setPaths(id, { [side]: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) go(); }}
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
        {row("left", left)}
        {row("right", right)}
        <div className={styles.actions}>
          <button className="btn" onClick={() => swapTabSides(id)} disabled={!left.trim() && !right.trim()}>
            <IconSwap size={14} />
            {t("welcome.swap")}
          </button>
          <button className="btn primary" onClick={go} disabled={!left.trim() || !right.trim()}>
            {t("welcome.compare")}
          </button>
        </div>
        {recent.length > 0 && (
          <section className={styles.recent} aria-label={t("recent.title")}>
            <div className={styles.recentHead}>
              <h2>{t("recent.title")}</h2>
              <button className="btn" onClick={() => void clearRecent()}>{t("recent.clear")}</button>
            </div>
            <ul className={styles.list}>
              {recent.map((item) => {
                const l = basename(item.left);
                const r = basename(item.right);
                const names = l === r ? l : `${l} ↔ ${r}`;
                const full = `${item.left}\n${item.right}`;
                const now = Date.now();
                return (
                  <li key={`${item.kind}|${item.left}|${item.right}`} className={styles.item}>
                    <button
                      className={`${styles.open} ${item.missing ? styles.missing : ""}`}
                      aria-disabled={item.missing}
                      title={item.missing ? `${t("recent.missingHint")}\n${full}` : full}
                      onClick={() => openRecent(item)}
                    >
                      <span className={styles.icon} role="img" aria-label={t(item.kind === "folder" ? "recent.folder" : "recent.file")}>
                        {item.kind === "folder" ? <IconFolder size={16} /> : <IconFile size={16} />}
                      </span>
                      <span className={styles.text}>
                        <span className={styles.names}>{names}</span>
                        <span className={styles.paths}>
                          {shortenPath(item.left)} ↔ {shortenPath(item.right)}
                        </span>
                      </span>
                      <span className={styles.when}>
                        {item.missing ? t("recent.missing") : relativeTime(item.openedMs, now, lang)}
                      </span>
                    </button>
                    <button
                      className={`btn icon ${styles.remove}`}
                      title={t("recent.remove")}
                      aria-label={`${t("recent.remove")}: ${names}`}
                      onClick={() => removeRecent(item)}
                    >
                      <IconClose size={13} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
