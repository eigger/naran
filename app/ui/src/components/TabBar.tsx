import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { canCloseTab, useStore, tabTitle } from "../store";
import { formatShortcuts } from "../platform";
import { IconClose, IconFile, IconFolder, IconPlus, IconSettings } from "./Icons";
import styles from "./TabBar.module.css";

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const t = useStore((s) => s.t);
  const { activate, closeTab, newTab, openSettings } = useStore.getState();
  const selectedTab = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const tab = selectedTab.current?.parentElement;
    const list = tabList.current;
    if (!tab || !list) return;
    const reveal = () => {
      const bounds = tab.getBoundingClientRect();
      const left = list.getBoundingClientRect().left + list.clientLeft;
      const right = left + list.clientWidth;
      if (bounds.left < left) list.scrollLeft += Math.floor(bounds.left - left);
      else if (bounds.right > right) list.scrollLeft += Math.ceil(bounds.right - right);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(tab);
    window.addEventListener("resize", reveal);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reveal);
    };
  }, [activeId, tabs.length]);

  const close = async (id: string, trigger: HTMLElement) => {
    const restoreFocus = document.activeElement === trigger;
    if (await closeTab(id) && restoreFocus) {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) selectedTab.current?.focus();
      });
    }
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = tabs.length;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + count - 1) % count; break;
      case "ArrowRight": next = (index + 1) % count; break;
      case "Home": next = 0; break;
      case "End": next = count - 1; break;
      case "Delete":
        if (!canCloseTab(tabs, tabs[index])) return;
        event.preventDefault();
        void close(tabs[index].id, event.currentTarget);
        return;
      default: return;
    }
    event.preventDefault();
    const id = tabs[next].id;
    activate(id);
    document.getElementById(`tab-${id}`)?.focus();
  };

  return (
    <div className={styles.bar}>
      <div ref={tabList} className={styles.tabs} role="tablist" aria-label={t("tab.list")}>
        {tabs.map((tab, index) => {
          const title = tabTitle(tab, t);
          const dirty = tab.kind === "file" && tab.dirty;
          const active = tab.id === activeId;
          const closable = canCloseTab(tabs, tab);
          return (
            <div
              key={tab.id}
              role="presentation"
              className={`${styles.tab} ${active ? styles.active : ""}`}
              title={tab.kind === "welcome" ? undefined : `${tab.left}\n${tab.right}`}
              onAuxClick={(e) => {
                if (e.button === 1 && closable) void closeTab(tab.id);
              }}
            >
              <button
                ref={active ? selectedTab : undefined}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-controls={`panel-${tab.id}`}
                aria-selected={active}
                aria-label={dirty ? `${title}, ${t("tab.modified")}` : undefined}
                tabIndex={active ? 0 : -1}
                className={styles.selectTab}
                onClick={() => activate(tab.id)}
                onKeyDown={(e) => onTabKey(e, index)}
              >
                <span className={styles.kind} aria-hidden="true">
                  {tab.kind === "folder" ? <IconFolder size={14} /> : tab.kind === "file" ? <IconFile size={14} /> : <IconPlus size={14} />}
                </span>
                <span className={styles.title}>{title}</span>
                {dirty && <span className={styles.dirty} aria-hidden="true">●</span>}
              </button>
              {closable && (
                <button
                  type="button"
                  className={styles.close}
                  aria-label={`${t("tab.close")}, ${title}`}
                  title={t("tab.close")}
                  tabIndex={active ? 0 : -1}
                  onClick={(e) => void close(tab.id, e.currentTarget)}
                >
                  <IconClose size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button className={`btn icon ${styles.add}`} onClick={() => newTab()} aria-label={t("tab.new")} title={formatShortcuts(`${t("tab.new")} (Ctrl+T)`)}>
        <IconPlus size={14} />
      </button>
      <div className={styles.spacer} />
      <button className="btn" onClick={openSettings}>
        <IconSettings size={14} />
        {t("toolbar.settings")}
      </button>
    </div>
  );
}
