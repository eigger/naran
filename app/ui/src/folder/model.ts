// Incrementally built tree of a folder comparison. Lives outside React state: events arrive in
// large batches, so the model is mutated in place and the UI re-reads it through `subscribe`.

import type {
  EntryStatus,
  EntryUpdate,
  FolderEntry,
  FolderProgress,
  FolderSummary,
  SideInfo,
} from "../ipc/types";

export interface FolderNode {
  path: string;
  rightPath?: string;
  name: string;
  depth: number;
  status: EntryStatus;
  error: string | null;
  left: SideInfo | null;
  right: SideInfo | null;
  parent: string; // "" for top level
  children: string[];
}

export interface FolderRow {
  node: FolderNode;
  isDir: boolean;
  expanded: boolean;
  /** Number of decided, non-identical files below a folder. */
  changed: number;
}

export interface FlattenOptions {
  statuses: ReadonlySet<EntryStatus>;
  query: string;
  collapsed: ReadonlySet<string>;
  filesOnly?: boolean;
}

export const FOLDER_DIFFERENCES: ReadonlySet<EntryStatus> = new Set(["different", "leftOnly", "rightOnly", "typeMismatch", "error"]);

export const FOLDER_STATUSES = ["same", "different", "leftOnly", "rightOnly", "typeMismatch", "error", "pending"] as const;

export function isFileResult(node: FolderNode) {
  const left = node.left?.kind;
  const right = node.right?.kind;
  return left === "file" || right === "file" || (left !== "dir" && right !== "dir");
}

export function findDifferenceRow(rows: readonly FolderRow[], selected: string | null, direction: 1 | -1) {
  const current = rows.findIndex(({ node }) => node.path === selected);
  const start = current < 0 && direction < 0 ? rows.length : current;
  for (let step = 1; step <= rows.length; step++) {
    const index = (start + step * direction + rows.length) % rows.length;
    const { node, isDir, expanded } = rows[index];
    if (!FOLDER_DIFFERENCES.has(node.status)) continue;
    if (!isDir || !expanded || node.status !== "different" || node.children.length === 0) return index;
  }
  return -1;
}

export class FolderModel {
  nodes = new Map<string, FolderNode>();
  roots: string[] = [];
  progress: FolderProgress | null = null;
  summary: FolderSummary | null = null;
  failed: string | null = null;
  running = true;
  version = 0;

  private listeners = new Set<() => void>();
  private rightPathAliases = new Map<string, string>();
  private unsorted = new Set<string>(); // parent paths ("" = roots) whose children need sorting
  private cache: { version: number; key: string; rows: FolderRow[] } | null = null;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = () => this.version;

  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Version changes immediately; listeners are notified at most every 60ms so event bursts coalesce. */
  private bump() {
    this.version++;
    if (this.notifyTimer !== null) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.listeners.forEach((l) => l());
    }, 60);
  }

  reset() {
    this.nodes.clear();
    this.rightPathAliases.clear();
    this.roots = [];
    this.unsorted.clear();
    this.progress = null;
    this.summary = null;
    this.failed = null;
    this.running = true;
    this.cache = null;
    this.bump();
  }

  applyEntries(entries: FolderEntry[]) {
    for (const e of entries) {
      const slash = e.path.lastIndexOf("/");
      let parent = slash >= 0 ? e.path.slice(0, slash) : "";
      if (parent && !this.nodes.has(parent)) parent = this.rightPathAliases.get(parent) ?? "";
      const depth = parent ? this.nodes.get(parent)!.depth + 1 : 0;
      this.nodes.set(e.path, {
        path: e.path,
        rightPath: e.rightPath,
        name: e.name,
        depth,
        status: e.status,
        error: e.error,
        left: e.left,
        right: e.right,
        parent,
        children: [],
      });
      if (e.rightPath && (e.left?.kind === "dir" || e.right?.kind === "dir")) {
        this.rightPathAliases.set(e.rightPath, e.path);
      }
      if (parent) this.nodes.get(parent)!.children.push(e.path);
      else this.roots.push(e.path);
      this.unsorted.add(parent);
    }
    this.bump();
  }

  applyUpdates(updates: EntryUpdate[]) {
    for (const u of updates) {
      const n = this.nodes.get(u.path);
      if (n) {
        n.status = u.status;
        n.error = u.error;
      }
    }
    this.bump();
  }

  setProgress(p: FolderProgress) {
    this.progress = p;
    this.bump();
  }

  setDone(summary: FolderSummary) {
    this.summary = summary;
    this.running = false;
    this.bump();
  }

  setFailed(message: string) {
    this.failed = message;
    this.running = false;
    this.bump();
  }

  private isDir(n: FolderNode) {
    return n.children.length > 0 || n.left?.kind === "dir" || n.right?.kind === "dir";
  }

  private sortPending() {
    if (this.unsorted.size === 0) return;
    const cmp = (a: string, b: string) => {
      const na = this.nodes.get(a)!;
      const nb = this.nodes.get(b)!;
      const da = this.isDir(na) ? 0 : 1;
      const db = this.isDir(nb) ? 0 : 1;
      if (da !== db) return da - db;
      const x = na.name.toLowerCase();
      const y = nb.name.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    };
    for (const p of this.unsorted) {
      if (p === "") this.roots.sort(cmp);
      else this.nodes.get(p)?.children.sort(cmp);
    }
    this.unsorted.clear();
  }

  /** Visible rows for the current filters (memoized per model version and options). */
  flatten(opts: FlattenOptions): FolderRow[] {
    const key = JSON.stringify([[...opts.statuses].sort(), opts.query, opts.filesOnly ? null : [...opts.collapsed]]);
    if (this.cache && this.cache.version === this.version && this.cache.key === key) return this.cache.rows;
    const q = opts.query.trim().toLowerCase();

    const selfMatches = (n: FolderNode) =>
      (opts.statuses.size === 0 || opts.statuses.has(n.status)) &&
      (!q || (opts.filesOnly ? n.path : n.name).toLowerCase().includes(q));

    if (opts.filesOnly) {
      const rows = [...this.nodes.values()]
        .filter((n) => isFileResult(n) && selfMatches(n))
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((node) => ({ node, isDir: false, expanded: false, changed: 0 }));
      this.cache = { version: this.version, key, rows };
      return rows;
    }

    this.sortPending();
    const rows: FolderRow[] = [];

    // Returns [visible, changedFileCount]; pushes rows in display order.
    const visit = (path: string, emit: boolean): [boolean, number] => {
      const n = this.nodes.get(path)!;
      const dir = this.isDir(n);
      const collapsed = opts.collapsed.has(path);
      if (!dir) {
        const vis = selfMatches(n);
        if (vis && emit) rows.push({ node: n, isDir: false, expanded: false, changed: 0 });
        return [vis, FOLDER_DIFFERENCES.has(n.status) ? 1 : 0];
      }
      const at = rows.length;
      let anyChild = false;
      let changed = 0;
      for (const c of n.children) {
        const [v, ch] = visit(c, emit && !collapsed);
        anyChild ||= v;
        changed += ch;
      }
      // A paired folder's aggregate status can come from a child excluded by the current filters.
      const aggregate = n.status === "different" && n.left?.kind === "dir" && n.right?.kind === "dir";
      const vis = anyChild || (selfMatches(n) && (!aggregate || opts.statuses.size === 0));
      if (vis && emit) rows.splice(at, 0, { node: n, isDir: true, expanded: !collapsed, changed });
      return [vis, changed];
    };

    for (const r of this.roots) visit(r, true);
    this.cache = { version: this.version, key, rows };
    return rows;
  }

  dirPaths(): string[] {
    const out: string[] = [];
    for (const n of this.nodes.values()) if (n.children.length > 0) out.push(n.path);
    return out;
  }
}
