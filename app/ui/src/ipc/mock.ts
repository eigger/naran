// In-memory backend used when the UI runs in a plain browser (no Tauri). Development aid only.

import type { FileContent, FolderEntry, RecentEntry, RecentKind, Settings } from "./types";

type Handler = (p: unknown) => void;
const listeners = new Map<string, Set<Handler>>();
const emit = (name: string, payload: unknown) => listeners.get(name)?.forEach((h) => h(payload));

function sample(variant: "a" | "b", lines = 400): FileContent {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    let l = `const value_${i} = compute(${i}, "item ${i}");`;
    if (variant === "b") {
      if (i % 97 === 5) l = l.replace("compute", "compute2");
      if (i % 131 === 7) continue;
      if (i % 83 === 9) out.push(`// inserted before ${i}`);
    }
    out.push(l);
  }
  return {
    text: out.join("\n") + "\n",
    encoding: "UTF-8",
    bom: false,
    lineEnding: variant === "a" ? "crLf" : "lf",
    mixedLineEndings: false,
    isBinary: false,
    hasDecodeErrors: false,
    size: 0,
    fingerprint: "mock",
  };
}

function lcsHunks(a: string, b: string): number[] {
  // Naive prefix/suffix trim, one hunk. Good enough for the mock.
  const x = a.split("\n"), y = b.split("\n");
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  return s === x.length && s === y.length ? [] : [s, x.length - e, s, y.length - e];
}

let settings: Settings = {
  theme: "system", language: "system", fontSize: 13, collapseMinLines: 8, excludeNames: [".git", "node_modules"],
  fileFilter: "all", filePatterns: null, fileViewMode: "split", folderStatuses: [], folderFilesOnly: false,
  compareContents: true, ignoreWhitespace: false, ignoreCase: false, ignoreBlankLines: false, showWhitespace: false, syntaxHighlight: true, missingLinesDisplay: "label", diffLineTone: "soft", autoCheckUpdates: true,
};
let job = 0;
let recent: RecentEntry[] = [];

export const mock = {
  listen(name: string, h: Handler) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name)!.add(h);
    return () => listeners.get(name)!.delete(h);
  },
  async invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    switch (cmd) {
      case "open_compare": {
        const l = sample("a"), r = sample("b");
        return { left: l, right: r, hunks: lcsHunks(l.text, r.text), stats: { hunks: 1, added: 1, removed: 1 }, identical: null } as T;
      }
      case "file_fingerprint": return "mock" as T;
      case "watch_files": return undefined as T;
      case "clear_file_watches": return undefined as T;
      case "diff_text": return lcsHunks(args.left as string, args.right as string) as T;
      case "open_file": return sample("a") as T;
      case "save_file": return { status: "saved", fingerprint: "mock" } as T;
      case "classify_paths": return { kind: String(args.left).endsWith("\\") ? "folder" : "file", left: args.left, right: args.right } as T;
      case "take_initial_requests": return [] as T;
      case "get_settings": return settings as T;
      case "set_settings": settings = { ...settings, ...args.patch as Partial<Settings> }; return settings as T;
      case "get_recent": return recent as T;
      case "record_recent": {
        const { kind, left, right } = args as { kind: RecentKind; left: string; right: string };
        recent = [{ kind, left, right, openedMs: Date.now() }, ...recent.filter((r) => !(r.kind === kind && r.left === left && r.right === right))].slice(0, 20);
        return undefined as T;
      }
      case "remove_recent": {
        const { kind, left, right } = args as { kind: RecentKind; left: string; right: string };
        recent = recent.filter((r) => !(r.kind === kind && r.left === left && r.right === right));
        return undefined as T;
      }
      case "paths_exist": return (args.paths as string[]).map(() => true) as T;
      case "clear_recent": recent = []; return undefined as T;
      case "cancel_job": return true as T;
      case "compare_folders": {
        const id = ++job;
        setTimeout(() => {
          const entries: FolderEntry[] = [];
          const side = (size: number) => ({ kind: "file" as const, size, modifiedMs: Date.now() });
          const dir = { kind: "dir" as const, size: 0, modifiedMs: Date.now() };
          for (let d = 0; d < 20; d++) {
            entries.push({ path: `dir${d}`, name: `dir${d}`, status: "pending", error: null, left: dir, right: dir });
            for (let f = 0; f < 50; f++) {
              const st = f % 7 === 0 ? "different" : f % 11 === 0 ? "leftOnly" : f % 13 === 0 ? "rightOnly" : "same";
              entries.push({
                path: `dir${d}/file${f}.txt`, name: `file${f}.txt`, status: st, error: null,
                left: st === "rightOnly" ? null : side(100 + f), right: st === "leftOnly" ? null : side(100 + f * 2),
              });
            }
          }
          emit("folder-progress", { jobId: id, phase: "scanLeft", done: entries.length, total: 0 });
          emit("folder-result", { jobId: id, type: "entries", entries });
          emit("folder-result", { jobId: id, type: "updates", updates: entries.filter((e) => e.left?.kind === "dir").map((e) => ({ path: e.path, status: "different", error: null })) });
          emit("folder-result", { jobId: id, type: "done", summary: { total: entries.length, same: 0, different: 0, leftOnly: 0, rightOnly: 0, typeMismatch: 0, error: 0, cancelled: false } });
        }, 100);
        return id as T;
      }
      default: throw new Error(`mock: unknown command ${cmd}`);
    }
  },
};
