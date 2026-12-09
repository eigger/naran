import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import filterPresets from "../../../../crates/naran-core/src/filter-presets.json";
import { api } from "../ipc/api";
import { findDifferenceRow, FOLDER_STATUSES, FolderModel, type FolderRow } from "../folder/model";
import { registerJob, unregisterJob } from "../folder/registry";
import { FILE_FILTERS, type EntryStatus, type FileFilter, type SideInfo } from "../ipc/types";
import { recompareHandles, useStore, type Tab } from "../store";
import { errorMessage, formatDate, formatSize, joinPath } from "../util";
import { VirtualList, type VirtualListHandle } from "./VirtualList";
import styles from "./FolderTab.module.css";

type Props = { tab: Extract<Tab, { kind: "folder" }> };

const ROW_HEIGHT = 28;
const DIFFERENCE_FILTER = new Set<EntryStatus>(FOLDER_STATUSES.filter((status) => status !== "same"));

export function FolderTab({ tab }: Props) {
  const t = useStore((s) => s.t);
  const excludeNames = useStore((s) => s.settings.excludeNames);
  const compareContents = useStore((s) => s.settings.compareContents);
  const modelRef = useRef<FolderModel>(null as unknown as FolderModel);
  if (!modelRef.current) modelRef.current = new FolderModel();
  const model = modelRef.current;
  const version = useSyncExternalStore(model.subscribe, model.getVersion);

  const jobRef = useRef<number | null>(null);
  const initialSettings = useStore.getState().settings;
  const [patterns, setPatterns] = useState(() => initialSettings.filePatterns ?? filterPresets[initialSettings.fileFilter]);
  const [draftPatterns, setDraftPatterns] = useState(patterns);
  const selectedPreset = (Object.keys(filterPresets) as FileFilter[]).find((id) => filterPresets[id] === patterns) ?? "custom";
  const applyPatterns = (value: string, preset?: FileFilter) => {
    setDraftPatterns(value);
    setPatterns(value);
    void useStore.getState().updateSettings({ filePatterns: value, ...(preset ? { fileFilter: preset } : {}) });
  };
  const [statuses, setStatuses] = useState<ReadonlySet<EntryStatus>>(
    () => new Set(useStore.getState().settings.folderStatuses),
  );
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const listRef = useRef<VirtualListHandle>(null);
  const excludeRef = useRef(excludeNames);
  excludeRef.current = excludeNames;
  const contentsRef = useRef(compareContents);
  contentsRef.current = compareContents;
  /** Bumped by every start/stop; a `compare_folders` call that returns for an older value is an orphan. */
  const genRef = useRef(0);
  /** Cancel was requested before the backend returned the job id. */
  const cancelEarly = useRef(false);

  /** Detaches from the current job (cancelling it) and invalidates any start still in flight. */
  const stop = useCallback(() => {
    genRef.current++;
    cancelEarly.current = false;
    if (jobRef.current !== null) {
      void api.cancelJob(jobRef.current);
      unregisterJob(jobRef.current);
      jobRef.current = null;
    }
  }, []);

  const start = useCallback(async () => {
    stop();
    const gen = genRef.current;
    model.reset();
    setCollapsed(new Set());
    try {
      const id = await api.compareFolders(tab.left, tab.right, {
        compareContents: contentsRef.current,
        excludeNames: excludeRef.current,
        filePatterns: patterns,
      });
      if (gen !== genRef.current) {
        // The tab was closed or rescanned while the call was pending: stop the orphan job.
        void api.cancelJob(id);
        unregisterJob(id);
        return;
      }
      jobRef.current = id;
      registerJob(id, model);
      if (cancelEarly.current) {
        cancelEarly.current = false;
        void api.cancelJob(id); // the job still reports `done` (cancelled), which ends the run state
      }
    } catch (e) {
      if (gen === genRef.current) model.setFailed(errorMessage(e));
    }
  }, [patterns, model, stop, tab.left, tab.right]);

  const cancel = () => {
    if (jobRef.current !== null) void api.cancelJob(jobRef.current);
    else cancelEarly.current = true;
  };

  useEffect(() => {
    void start();
    return stop;
  }, [start, stop]);

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    recompareHandles.set(tab.id, () => void startRef.current());
    return () => {
      recompareHandles.delete(tab.id);
    };
  }, [tab.id]);

  const toggleContents = (on: boolean) => {
    contentsRef.current = on;
    void useStore.getState().updateSettings({ compareContents: on });
    void start();
  };

  const rows = useMemo(
    () => model.flatten({ statuses, query, collapsed }),
    [model, version, statuses, query, collapsed], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const counts = useMemo(() => {
    const totals = { same: 0, different: 0, leftOnly: 0, rightOnly: 0, typeMismatch: 0, error: 0, pending: 0 };
    for (const node of model.nodes.values()) totals[node.status]++;
    return totals;
  }, [model, version]);
  const differencesOnly = statuses.size === DIFFERENCE_FILTER.size && !statuses.has("same");

  const selectStatuses = (next: ReadonlySet<EntryStatus>) => {
    setStatuses(next);
    void useStore.getState().updateSettings({ folderStatuses: [...next] });
  };

  const toggleStatus = (status: EntryStatus) => {
    const next = new Set(statuses);
    if (!next.delete(status)) next.add(status);
    selectStatuses(next);
  };

  const moveDifference = useCallback((direction: 1 | -1) => {
    const index = findDifferenceRow(rows, selected, direction);
    if (index < 0) return;
    setSelected(rows[index].node.path);
    listRef.current?.focus();
    listRef.current?.scrollToIndex(index);
  }, [rows, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { activeId, dialog } = useStore.getState();
      if (activeId !== tab.id || dialog || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey && key === "f") {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if ((e.ctrlKey && key === "n") || (!e.ctrlKey && key === "f8")) {
        moveDifference(1);
      } else if ((e.ctrlKey && key === "p") || (!e.ctrlKey && key === "f7")) {
        moveDifference(-1);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab.id, moveDifference]);

  const toggle = (path: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (!n.delete(path)) n.add(path);
      return n;
    });

  const open = (row: FolderRow) => {
    if (row.isDir) return toggle(row.node.path);
    const { left, right } = row.node;
    if (left?.kind === "file" && right?.kind === "file") {
      useStore.getState().openFileCompare(joinPath(tab.left, row.node.path), joinPath(tab.right, row.node.path));
    } else {
      useStore.getState().toast(t("folder.noSideOpen"));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return;
    const current = rows.findIndex((r) => r.node.path === selected);
    const idx = Math.max(0, current);
    const move = (to: number) => {
      const i = Math.min(rows.length - 1, Math.max(0, to));
      setSelected(rows[i].node.path);
      listRef.current?.scrollToIndex(i);
    };
    const row = rows[idx];
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); return move(current + 1);
      case "ArrowUp": e.preventDefault(); return move(idx - 1);
      case "PageDown": e.preventDefault(); return move(idx + 15);
      case "PageUp": e.preventDefault(); return move(idx - 15);
      case "Home": e.preventDefault(); return move(0);
      case "End": e.preventDefault(); return move(rows.length - 1);
      case "ArrowRight": if (row?.isDir && !row.expanded) { e.preventDefault(); toggle(row.node.path); } return;
      case "ArrowLeft": if (row?.isDir && row.expanded) { e.preventDefault(); toggle(row.node.path); } return;
      case "Enter": if (row) { e.preventDefault(); open(row); } return;
    }
  };

  const progress = model.progress;
  const pct = progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : null;
  const s = model.summary;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <label className={styles.fileFilter}>
          {t("folder.fileFilter")}
          <select className="select" value={selectedPreset} onChange={(e) => {
            const filter = e.target.value as FileFilter;
            if (filter in filterPresets) applyPatterns(filterPresets[filter], filter);
          }}>
            {Object.entries(FILE_FILTERS).map(([id, label]) => (
              <option key={id} value={id}>{label ?? t("folder.allFiles")}</option>
            ))}
            {selectedPreset === "custom" && <option value="custom">{t("folder.customFilter")}</option>}
          </select>
        </label>
        <input className={`input ${styles.patterns}`} aria-label={t("folder.patterns")} title={t("folder.patterns")}
          value={draftPatterns} onChange={(e) => setDraftPatterns(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              applyPatterns(draftPatterns);
            }
          }} />
        <button className="btn" onClick={() => applyPatterns(draftPatterns)}>{t("folder.applyPatterns")}</button>
        <input ref={searchRef} className={`input ${styles.search}`} aria-label={t("folder.search")} title={`${t("folder.search")} (Ctrl+F)`} placeholder={t("folder.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn icon" onClick={() => moveDifference(-1)} aria-label={t("toolbar.prev")} title={t("toolbar.prev")}>↑</button>
        <button className="btn icon" onClick={() => moveDifference(1)} aria-label={t("toolbar.next")} title={t("toolbar.next")}>↓</button>
        <label className={styles.check} title={t("folder.verifyContents.tip")}>
          <input type="checkbox" checked={compareContents} onChange={(e) => toggleContents(e.target.checked)} />
          {t("folder.verifyContents")}
        </label>
        <span className="sep" />
        <button className="btn" onClick={() => setCollapsed(new Set())}>{t("folder.expandAll")}</button>
        <button className="btn" onClick={() => setCollapsed(new Set(model.dirPaths()))}>{t("folder.collapseAll")}</button>
        <span className={styles.grow} />
        {model.running ? (
          <button className="btn" onClick={cancel}>{t("folder.cancel")}</button>
        ) : (
          <button className="btn" onClick={() => void start()}>{t("folder.rescan")}</button>
        )}
      </div>
      <div className={styles.filters} role="group" aria-label={t("folder.resultFilters")}>
        <button className={`btn ${statuses.size === 0 ? "active" : ""}`} aria-pressed={statuses.size === 0} onClick={() => selectStatuses(new Set())}>{t("folder.showAll")}</button>
        <button className={`btn ${differencesOnly ? "active" : ""}`} aria-pressed={differencesOnly} onClick={() => selectStatuses(DIFFERENCE_FILTER)}>{t("folder.diffOnly")}</button>
        <span className="sep" />
        {FOLDER_STATUSES.map((status) => (
          <button key={status} className={`btn ${statuses.has(status) ? "active" : ""}`} aria-pressed={statuses.has(status)} onClick={() => toggleStatus(status)}>
            {t(status === "pending" && !model.running ? "folder.status.unchecked" : `folder.status.${status}`)}
            <span className={styles.filterCount}>{counts[status].toLocaleString()}</span>
          </button>
        ))}
      </div>

      <div className={styles.progress} hidden={!model.running}>
        <div className={`${styles.bar} ${pct === null ? styles.indeterminate : ""}`} style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      {model.running && progress && (
        <div className={styles.progressText}>
          {t(`folder.progress.${progress.phase}`)} ·{" "}
          {progress.total > 0
            ? t("folder.progress.items", { done: progress.done.toLocaleString(), total: progress.total.toLocaleString() })
            : t("folder.progress.itemsOnly", { done: progress.done.toLocaleString() })}
        </div>
      )}
      {model.failed && <div className={styles.failBanner}>{t("folder.failed")}: {model.failed}</div>}

      <div className={`${styles.row} ${styles.head}`}>
        <span>{t("folder.col.name")}</span>
        <span className={styles.num}>{t("folder.col.left")}</span>
        <span>&nbsp;</span>
        <span>{t("folder.col.status")}</span>
        <span className={styles.num}>{t("folder.col.right")}</span>
        <span>&nbsp;</span>
      </div>

      <VirtualList
        ref={listRef}
        count={rows.length}
        rowHeight={ROW_HEIGHT}
        className={styles.list}
        onKeyDown={onKeyDown}
        renderRow={(i, style) => {
          const row = rows[i];
          const n = row.node;
          return (
            <div
              key={n.path}
              style={style}
              className={`${styles.row} ${styles[n.status]} ${selected === n.path ? styles.selected : ""}`}
              onClick={() => setSelected(n.path)}
              onDoubleClick={() => open(row)}
              title={n.error ?? n.path}
            >
              <span className={styles.name} style={{ paddingLeft: 8 + n.depth * 16 }}>
                {row.isDir ? (
                  <button className={styles.twisty} onClick={(e) => { e.stopPropagation(); toggle(n.path); }} aria-label="toggle">
                    {row.expanded ? "▾" : "▸"}
                  </button>
                ) : (
                  <span className={styles.twisty} />
                )}
                <span className={styles.icon}>{row.isDir ? "▤" : "≡"}</span>
                <span className={styles.label}>{n.name}</span>
                {row.isDir && row.changed > 0 && <span className={styles.badge}>{t("folder.changes", { n: row.changed.toLocaleString() })}</span>}
              </span>
              <span className={styles.num}>{side(n.left, row.isDir)}</span>
              <span className={styles.date}>{n.left ? formatDate(n.left.modifiedMs) : ""}</span>
              <span className={styles.statusCell}>
                <StatusBadge status={n.status} settled={!model.running} />
              </span>
              <span className={styles.num}>{side(n.right, row.isDir)}</span>
              <span className={styles.date}>{n.right ? formatDate(n.right.modifiedMs) : ""}</span>
            </div>
          );
        }}
      />
      {rows.length === 0 && !model.running && !model.failed && <div className={styles.empty}>{t("folder.empty")}</div>}

      <div className={styles.status}>
        {s ? (
          <>
            <span>{t("folder.summary", {
              total: s.total.toLocaleString(), different: s.different.toLocaleString(), leftOnly: s.leftOnly.toLocaleString(),
              rightOnly: s.rightOnly.toLocaleString(), same: s.same.toLocaleString(),
            })}</span>
            {s.cancelled && <span className="muted">· {t("folder.cancelled")}</span>}
          </>
        ) : (
          <span>{model.nodes.size.toLocaleString()}</span>
        )}
        <span className={styles.grow} />
        <span className={styles.path} title={`${tab.left}\n${tab.right}`}>{tab.left} ↔ {tab.right}</span>
      </div>
    </div>
  );
}

function side(info: SideInfo | null, isDir: boolean): string {
  if (!info || isDir || info.kind !== "file") return "";
  return formatSize(info.size);
}

/** `settled`: the run is over, so an entry that is still pending was never verified (cancelled/failed). */
function StatusBadge({ status, settled }: { status: EntryStatus; settled: boolean }) {
  const t = useStore((s) => s.t);
  const unchecked = status === "pending" && settled;
  return (
    <span className={`${styles.pill} ${styles[`pill_${status}`]}`}>
      {t(unchecked ? "folder.status.unchecked" : `folder.status.${status}`)}
    </span>
  );
}
