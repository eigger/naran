export type LineEnding = "lf" | "crLf" | "cr";

export interface EolRun {
  ending: LineEnding;
  count: number;
}

export interface FileContent {
  text: string;
  encoding: string;
  bom: boolean;
  lineEnding: LineEnding;
  mixedLineEndings: boolean;
  /** Original per-line-break endings; only present when `mixedLineEndings`. */
  lineEndingRuns?: EolRun[];
  isBinary: boolean;
  hasDecodeErrors: boolean;
  size: number;
  fingerprint: string;
}

export interface DiffStats {
  hunks: number;
  removed: number;
  added: number;
}

export interface CompareResult {
  left: FileContent;
  right: FileContent;
  /** Flat [aStart, aEnd, bStart, bEnd, ...] 0-based, end exclusive line ranges. */
  hunks: number[];
  stats: DiffStats;
  identical: boolean | null;
}

export interface DiffOptions {
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
  ignoreBlankLines: boolean;
}

export interface CompareOptions extends Partial<DiffOptions> {
  leftEncoding?: string;
  rightEncoding?: string;
}

export type RequestKind = "file" | "folder" | "mismatch" | "missing" | "single";

export type RecentKind = "file" | "folder";

export interface RecentEntry {
  kind: RecentKind;
  left: string;
  right: string;
  /** Last opened time, ms since the Unix epoch. */
  openedMs: number;
}

/** An entry plus whether either path no longer exists (filled in after the list is shown). */
export interface RecentItem extends RecentEntry {
  missing: boolean;
}

export interface OpenRequest {
  kind: RequestKind;
  left: string;
  right: string;
}

export const FILE_FILTERS = {
  all: null,
  csharp: "C#",
  cpp: "C++",
  mfc: "MFC",
  java: "Java / Kotlin",
  python: "Python",
  web: "Web",
  rust: "Rust",
} as const;

export type FileFilter = keyof typeof FILE_FILTERS;
export type ViewMode = "split" | "unified";

export interface Settings {
  theme: "system" | "light" | "dark";
  language: "system" | "ko" | "en";
  fontSize: number;
  collapseMinLines: number;
  excludeNames: string[];
  fileFilter: FileFilter;
  filePatterns: string | null;
  fileViewMode: ViewMode;
  folderStatuses: EntryStatus[];
  folderFilesOnly: boolean;
  /** Folder compare: verify file contents (true) or trust size + modification time (false). */
  compareContents: boolean;
  /** File compare options, used as the starting point of new comparisons. */
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
  ignoreBlankLines: boolean;
  /** File compare display option: draw spaces and tabs. */
  showWhitespace: boolean;
  syntaxHighlight: boolean;
  missingLinesDisplay: MissingLinesDisplay;
  diffLineTone: DiffLineTone;
  autoCheckUpdates: boolean;
}

export type MissingLinesDisplay = "none" | "box" | "label";
export type DiffLineTone = "soft" | "vivid" | "minimal";

export type EntryKind = "file" | "dir" | "link";
export type EntryStatus =
  | "same"
  | "different"
  | "leftOnly"
  | "rightOnly"
  | "typeMismatch"
  | "error"
  | "pending";

export interface SideInfo {
  kind: EntryKind;
  size: number;
  modifiedMs: number | null;
}

export interface FolderEntry {
  path: string;
  rightPath?: string;
  name: string;
  status: EntryStatus;
  error: string | null;
  left: SideInfo | null;
  right: SideInfo | null;
}

export interface EntryUpdate {
  path: string;
  status: EntryStatus;
  error: string | null;
}

export interface FolderSummary {
  total: number;
  same: number;
  different: number;
  leftOnly: number;
  rightOnly: number;
  typeMismatch: number;
  error: number;
  cancelled: boolean;
}

export interface FolderProgress {
  jobId: number;
  phase: "scanLeft" | "scanRight" | "compare";
  done: number;
  total: number;
}

export type FolderResultEvent =
  | { jobId: number; type: "entries"; entries: FolderEntry[] }
  | { jobId: number; type: "updates"; updates: EntryUpdate[] }
  | { jobId: number; type: "done"; summary: FolderSummary }
  | { jobId: number; type: "failed"; message: string };

export interface FolderOptions {
  compareContents?: boolean;
  mtimeToleranceMs?: number;
  excludeNames?: string[];
  fileFilter?: FileFilter;
  filePatterns?: string;
}
