import { useStore, tabTitle } from "../store";
import { formatShortcuts } from "../platform";
import styles from "./TabBar.module.css";

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const t = useStore((s) => s.t);
  const { activate, closeTab, newTab, openSettings } = useStore.getState();

  return (
    <div className={styles.bar} role="tablist">
      {tabs.map((tab) => {
        const title = tabTitle(tab, t);
        const dirty = tab.kind === "file" && tab.dirty;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            className={`${styles.tab} ${tab.id === activeId ? styles.active : ""}`}
            title={tab.kind === "welcome" ? undefined : `${tab.left}\n${tab.right}`}
            onClick={() => activate(tab.id)}
            onAuxClick={(e) => {
              if (e.button === 1) void closeTab(tab.id);
            }}
          >
            <span className={styles.kind}>{tab.kind === "folder" ? "▤" : tab.kind === "file" ? "≡" : "＋"}</span>
            <span className={styles.title}>{title}</span>
            {dirty && <span className={styles.dirty} aria-label="modified">●</span>}
            <button
              className={styles.close}
              aria-label={t("tab.close")}
              title={t("tab.close")}
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(tab.id);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
      <button className={`btn icon ${styles.add}`} onClick={() => newTab()} title={formatShortcuts(`${t("tab.new")} (Ctrl+T)`)}>
        +
      </button>
      <div className={styles.spacer} />
      <button className="btn" onClick={openSettings}>
        <span aria-hidden="true">⚙</span>
        {t("toolbar.settings")}
      </button>
    </div>
  );
}
