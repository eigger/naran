import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { formatShortcuts, hasForeignMod, isMod } from "../platform";
import filterPresets from "../../../../crates/naran-core/src/filter-presets.json";
import { api } from "../ipc/api";
import { findDifferenceRow, FOLDER_DIFFERENCES, FOLDER_STATUSES, FolderModel, isFileResult, type FolderRow } from "../folder/model";
import { registerJob, unregisterJob } from "../folder/registry";
import { FILE_FILTERS, type EntryStatus, type FileFilter, type SideInfo } from "../ipc/types";
import { recompareHandles, useStore, type Tab } from "../store";
import { errorMessage, formatDate, formatSize, joinPath, shortenPath } from "../util";
import { useUpdateInProgress } from "./UpdateSettings";
import { VirtualList, type VirtualListHandle } from "./VirtualList";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCollapseAll,
  IconExpandAll,
  IconFile,
  IconFolder,
  IconSwap,
} from "./Icons";
import styles from "./FolderTab.module.css";

type Props = { tab: Extract<Tab, { kind: "folder" }> };

const ROW_HEIGHT = 28;
const TABLE_MIN_WIDTH = 784;

export function FolderTab({ tab }: Props) {
  const t = useStore((s) => s.t);
  const updating = useUpdateInProgress();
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
    () => new Set(initialSettings.folderStatuses),
  );
  const [filesOnly, setFilesOnly] = useState(initialSettings.folderFilesOnly);
  const [query, setQuery] = useState("");
  const searchLabel = t(filesOnly ? "folder.searchPath" : "folder.search");
  const searchRef = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const listRef = useRef<VirtualListHandle>(null);
  const gridId = useId();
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
    () => model.flatten({ statuses, query, collapsed, filesOnly }),
    [model, version, statuses, query, collapsed, filesOnly], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const counts = useMemo(() => {
    const totals = { same: 0, different: 0, leftOnly: 0, rightOnly: 0, typeMismatch: 0, error: 0, pending: 0 };
    for (const node of model.nodes.values()) {
      if (!filesOnly || isFileResult(node)) totals[node.status]++;
    }
    return totals;
  }, [model, version, filesOnly]);
  const differencesOnly = statuses.size === FOLDER_DIFFERENCES.size && [...FOLDER_DIFFERENCES].every((status) => statuses.has(status));

  const selectStatuses = (next: ReadonlySet<EntryStatus>) => {
    setStatuses(next);
    void useStore.getState().updateSettings({ folderStatuses: [...next] });
  };

  const toggleStatus = (status: EntryStatus) => {
    const next = new Set(statuses);
    if (!next.delete(status)) next.add(status);
    selectStatuses(next);
  };

  const selectRow = useCallback((index: number) => {
    setSelected(rows[index].node.path);
    listRef.current?.focus();
    listRef.current?.scrollToIndex(index);
  }, [rows]);

  const moveDifference = useCallback((direction: 1 | -1) => {
    const index = findDifferenceRow(rows, selected, direction);
    if (index >= 0) selectRow(index);
  }, [rows, selected, selectRow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { activeId, dialog } = useStore.getState();
      if (activeId !== tab.id || dialog || updating || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || hasForeignMod(e)) return;
      const key = e.key.toLowerCase();
      const mod = isMod(e);
      if (!mod && (key === "arrowup" || key === "arrowdown")) {
        const target = e.target;
        if (target instanceof HTMLElement && (target.matches("input:not([type=checkbox]), select, textarea") || target.isContentEditable)) return;
        if (rows.length === 0) return;
        e.preventDefault();
        const current = rows.findIndex((row) => row.node.path === selected);
        const next = current < 0 ? 0 : current + (key === "arrowdown" ? 1 : -1);
        selectRow(Math.max(0, Math.min(rows.length - 1, next)));
      } else if (mod && key === "f") {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if ((mod && key === "n") || (!mod && key === "f8")) {
        moveDifference(1);
      } else if ((mod && key === "p") || (!mod && key === "f7")) {
        moveDifference(-1);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab.id, updating, rows, selected, selectRow, moveDifference]);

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
      const { path, rightPath } = row.node;
      useStore.getState().openFileCompare(joinPath(tab.left, path), joinPath(tab.right, rightPath ?? path));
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
      selectRow(i);
    };
    const row = rows[idx];
    switch (e.key) {
      case "PageDown": e.preventDefault(); return move(idx + 15);
      case "PageUp": e.preventDefault(); return move(idx - 15);
      case "Home": e.preventDefault(); return move(0);
      case "End": e.preventDefault(); return move(rows.length - 1);
      case "ArrowRight": if (row?.isDir && !row.expanded) { e.preventDefault(); toggle(row.node.path); } return;
      case "ArrowLeft": if (row?.isDir && row.expanded) { e.preventDefault(); toggle(row.node.path); } return;
      case "Enter": if (row) { e.preventDefault(); open(row); } return;
    }
  };

  const patternsDirty = draftPatterns !== patterns;
  const activeIndex = useMemo(
    () => (selected ? rows.findIndex((row) => row.node.path === selected) : -1),
    [rows, selected],
  );
  const progress = model.progress;
  const pct = progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : null;
  const s = model.summary;
  const header = (
    <div role="rowgroup">
      <div className={`${styles.row} ${styles.head}`} role="row">
        <span role="columnheader">{t(filesOnly ? "folder.col.path" : "folder.col.name")}</span>
        <span role="columnheader" className={styles.num}>{t("folder.col.left")}</span>
        <span role="columnheader">{t("folder.col.modified")}</span>
        <span role="columnheader">{t("folder.col.status")}</span>
        <span role="columnheader" className={styles.num}>{t("folder.col.right")}</span>
        <span role="columnheader">{t("folder.col.modified")}</span>
      </div>
    </div>
  );

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div className={styles.patternControls}>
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
          <button className={`btn ${patternsDirty ? "active" : ""}`} onClick={() => applyPatterns(draftPatterns)}>{t("folder.applyPatterns")}</button>
          {model.running ? (
            <button className="btn" onClick={cancel}>{t("folder.cancel")}</button>
          ) : (
            <button className="btn" onClick={() => void start()}>{t("folder.rescan")}</button>
          )}
          <button
            className="btn icon"
            disabled={tab.left === tab.right}
            onClick={() => useStore.getState().swapTabSides(tab.id)}
            aria-label={t("toolbar.swap")}
            title={t("toolbar.swap")}
          >
            <IconSwap size={14} />
          </button>
        </div>
        <div className={styles.viewControls}>
          <div className={styles.searchWrap}>
            <input
              ref={searchRef}
              className={`input ${styles.search} ${query ? styles.searchHasClear : ""}`}
              aria-label={searchLabel}
              title={formatShortcuts(`${searchLabel} (Ctrl+F)`)}
              placeholder={searchLabel}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button
                type="button"
                className={styles.clearSearch}
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label={t("folder.clearSearch")}
                title={t("folder.clearSearch")}
              >
                <IconClose size={12} />
              </button>
            )}
          </div>
          <button className="btn icon" onClick={() => moveDifference(-1)} aria-label={t("toolbar.prev")} title={t("toolbar.prev")}><IconArrowUp size={14} /></button>
          <button className="btn icon" onClick={() => moveDifference(1)} aria-label={t("toolbar.next")} title={t("toolbar.next")}><IconArrowDown size={14} /></button>
          <label className={styles.check} title={t("folder.verifyContents.tip")}>
            <input type="checkbox" checked={compareContents} onChange={(e) => toggleContents(e.target.checked)} />
            {t("folder.verifyContents")}
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={filesOnly} onChange={(e) => {
              const checked = e.target.checked;
              setFilesOnly(checked);
              void useStore.getState().updateSettings({ folderFilesOnly: checked });
            }} />
            {t("folder.filesOnly")}
          </label>
          {!filesOnly && (
            <div className={styles.treeControls}>
              <button className={`btn ${styles.treeAction}`} onClick={() => setCollapsed(new Set())} aria-label={t("folder.expandAll")} title={t("folder.expandAll")}>
                <span className={styles.treeLabel}>{t("folder.expandAll")}</span>
                <span className={styles.treeIcon} aria-hidden="true"><IconExpandAll size={14} /></span>
              </button>
              <button className={`btn ${styles.treeAction}`} onClick={() => setCollapsed(new Set(model.dirPaths()))} aria-label={t("folder.collapseAll")} title={t("folder.collapseAll")}>
                <span className={styles.treeLabel}>{t("folder.collapseAll")}</span>
                <span className={styles.treeIcon} aria-hidden="true"><IconCollapseAll size={14} /></span>
              </button>
            </div>
          )}
        </div>
      </div>
      <div className={styles.filters} role="group" aria-label={t("folder.resultFilters")}
        onFocus={(e) => e.target.scrollIntoView({ block: "nearest", inline: "nearest" })}>
        <button className={`btn ${statuses.size === 0 ? "active" : ""}`} aria-pressed={statuses.size === 0} onClick={() => selectStatuses(new Set())}>{t("folder.showAll")}</button>
        <button className={`btn ${differencesOnly ? "active" : ""}`} aria-pressed={differencesOnly} onClick={() => selectStatuses(FOLDER_DIFFERENCES)}>{t("folder.diffOnly")}</button>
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

      <div className={styles.results}>
        <VirtualList
          ref={listRef}
          count={rows.length}
          rowHeight={ROW_HEIGHT}
          minWidth={TABLE_MIN_WIDTH}
          header={header}
          className={styles.list}
          role={filesOnly ? "grid" : "treegrid"}
          ariaLabel={t("folder.results")}
          activeDescendant={activeIndex >= 0 ? `${gridId}-row-${activeIndex}` : undefined}
          onKeyDown={onKeyDown}
          renderRow={(i, style) => {
            const row = rows[i];
            const n = row.node;
            return (
              <div
                key={n.path}
                id={`${gridId}-row-${i}`}
                style={style}
                role="row"
                aria-selected={selected === n.path}
                aria-level={!filesOnly ? n.depth + 1 : undefined}
                aria-expanded={row.isDir && !filesOnly ? row.expanded : undefined}
                className={`${styles.row} ${styles[n.status]} ${selected === n.path ? styles.selected : ""}`}
                onClick={() => selectRow(i)}
                onDoubleClick={() => open(row)}
                title={n.error ?? n.path}
              >
                <span role="gridcell" className={styles.name} style={{ paddingLeft: filesOnly ? 8 : 8 + n.depth * 16 }}>
                  {row.isDir ? (
                    <button
                      className={styles.twisty}
                      onClick={(e) => { e.stopPropagation(); toggle(n.path); }}
                      aria-label={t(row.expanded ? "folder.collapseRow" : "folder.expandRow", { name: n.name })}
                      aria-expanded={row.expanded}
                    >
                      {row.expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                    </button>
                  ) : (
                    !filesOnly && <span className={styles.twisty} aria-hidden="true" />
                  )}
                  <span className={styles.icon} aria-hidden="true">{row.isDir ? <IconFolder size={14} /> : <IconFile size={14} />}</span>
                  <span className={styles.label}>{filesOnly ? n.path : n.name}</span>
                  {row.isDir && row.changed > 0 && <span className={styles.badge}>{t("folder.changes", { n: row.changed.toLocaleString() })}</span>}
                </span>
                <span role="gridcell" className={styles.num}>{side(n.left, row.isDir)}</span>
                <span role="gridcell" className={styles.date}>{n.left ? formatDate(n.left.modifiedMs) : ""}</span>
                <span role="gridcell" className={styles.statusCell}>
                  <StatusBadge status={n.status} settled={!model.running} />
                </span>
                <span role="gridcell" className={styles.num}>{side(n.right, row.isDir)}</span>
                <span role="gridcell" className={styles.date}>{n.right ? formatDate(n.right.modifiedMs) : ""}</span>
              </div>
            );
          }}
        />
        {rows.length === 0 && !model.running && !model.failed && <div className={styles.empty}>{t("folder.empty")}</div>}
      </div>

      <div className={styles.status}>
        {s ? (
          <>
            <span className={styles.summary}>{t("folder.summary", {
              total: s.total.toLocaleString(), different: s.different.toLocaleString(), leftOnly: s.leftOnly.toLocaleString(),
              rightOnly: s.rightOnly.toLocaleString(), same: s.same.toLocaleString(),
            })}</span>
            {s.cancelled && <span className="muted">· {t("folder.cancelled")}</span>}
          </>
        ) : (
          <span>{model.nodes.size.toLocaleString()}</span>
        )}
        <span className={styles.path} title={`${tab.left}\n${tab.right}`}>{shortenPath(tab.left, 44)} ↔ {shortenPath(tab.right, 44)}</span>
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
