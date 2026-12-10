import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasForeignMod, isMod } from "../platform";
import { api, events } from "../ipc/api";
import type { CompareResult, DiffOptions, FileContent, LineEnding, MissingLinesDisplay } from "../ipc/types";
import { sameDiffOptions } from "../editor/diffOptions";
import { CompareController, type CompareSnapshot, type CopyDir, type Mode } from "../editor/compareController";
import { fileTabHandles, recompareHandles, useStore, type Tab } from "../store";
import { binaryReloadAction, decideExternalChange, isCheckStale, reloadConfirmKind } from "../editor/externalChange";
import { translate, type Key, type Lang } from "../i18n";
import { basename, errorMessage, formatSize, shortenPath, splitPath } from "../util";
import { Minimap } from "./Minimap";
import { OptionsMenu } from "./OptionsMenu";
import {
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconDoubleArrowLeft,
  IconDoubleArrowRight,
  IconRedo,
  IconRefresh,
  IconSwap,
  IconUndo,
} from "./Icons";
import { detectLanguage, languageLabel, loadLanguage } from "../editor/language";
import styles from "./FileTab.module.css";

type Props = { tab: Extract<Tab, { kind: "file" }>; active: boolean };
type Side = "left" | "right";

const ENCODINGS = ["UTF-8", "UTF-16LE", "UTF-16BE", "EUC-KR", "windows-1252", "Shift_JIS", "GBK", "Big5"];
const LINE_ENDINGS: Array<[LineEnding, string]> = [["crLf", "CRLF"], ["lf", "LF"], ["cr", "CR"]];

const OPTION_ITEMS: Array<[keyof DiffOptions, Key, Key]> = [
  ["ignoreWhitespace", "options.whitespace", "options.whitespaceTitle"],
  ["ignoreCase", "options.case", "options.caseTitle"],
  ["ignoreBlankLines", "options.blankLines", "options.blankLinesTitle"],
];

function editorPhrases(lang: Lang): Record<string, string> {
  return {
    ...(lang === "ko" && {
      "$ unchanged lines": "변경 없는 $줄 (클릭하여 펼치기)",
      "$ more lines": "$줄 더 보기",
      "No content on the left": "왼쪽에 내용 없음",
      "No content on the right": "오른쪽에 내용 없음",
      "Apply block to the right": "블록 전체를 오른쪽에 적용",
      "Apply block to the left": "블록 전체를 왼쪽에 적용",
      "Apply this line to the right": "이 줄을 오른쪽에 적용",
      "Apply this line to the left": "이 줄을 왼쪽에 적용",
      "Apply selected lines to the right ($)": "선택한 $줄을 오른쪽에 적용",
      "Apply selected lines to the left ($)": "선택한 $줄을 왼쪽에 적용",
    }),
    // CodeMirror's Accept copies from the right document; Reject copies from the left.
    Accept: translate(lang, "file.copyLeft"),
    Reject: translate(lang, "file.copyRight"),
  };
}

const SIDES = ["left", "right"] as const;

const EMPTY: CompareSnapshot = {
  dirtyLeft: false, dirtyRight: false, canUndo: false, canRedo: false, chunkCount: 0, stats: { added: 0, deleted: 0, modified: 0 }, current: -1, line: 1, col: 1, layoutVersion: 0, rediffPending: false,
};

export function FileTab({ tab, active }: Props) {
  const t = useStore((s) => s.t);
  const lang = useStore((s) => s.lang());
  const dark = useStore((s) => s.isDark());
  const fontSize = useStore((s) => s.settings.fontSize);
  const collapseMin = useStore((s) => s.settings.collapseMinLines);
  const showWhitespace = useStore((s) => s.settings.showWhitespace);
  const syntax = useStore((s) => s.settings.syntaxHighlight);
  const missingLinesDisplay = useStore((s) => s.settings.missingLinesDisplay);
  const updateSettings = useStore((s) => s.updateSettings);
  const { setDirty, setMode: storeSetMode, setDiffOptions, toast, askConfirm, askDirty } = useStore.getState();

  const hostRef = useRef<HTMLDivElement>(null);
  const [ctrl, setCtrl] = useState<CompareController | null>(null);
  const [phase, setPhaseState] = useState<"loading" | "ready" | "binary" | "error">("loading");
  const [error, setError] = useState("");
  const [snap, setSnap] = useState<CompareSnapshot>(EMPTY);
  const [meta, setMeta] = useState<{ left: FileContent; right: FileContent } | null>(null);
  const [binary, setBinary] = useState<CompareResult | null>(null);
  /** Sides whose line ending was changed (saved even without text edits). */
  const [leMod, setLeMod] = useState({ left: false, right: false });

  /** Per side: the file changed (or vanished) on disk while it has unsaved edits. */
  const [external, setExternal] = useState<Partial<Record<Side, { kind: "changed" | "deleted" | "binary"; fp: string }>>>({});
  /** Disk state the user dismissed with "Ignore"; the same state is not reported again. */
  const ignoredFp = useRef<Partial<Record<Side, string>>>({});
  /** Bumped when a save starts and ends, so a disk check that overlapped one can be retried. */
  const saveEpoch = useRef(0);
  const alive = useRef(true);
  /** Sides whose disk check was postponed (busy, loading, saving); redone when that ends. */
  const pendingCheck = useRef<Partial<Record<Side, boolean>>>({});
  const checkRef = useRef<(side: Side, attempt?: number) => Promise<void>>(async () => {});
  const activeRef = useRef(active);
  activeRef.current = active;
  const lastReloadToast = useRef(0);
  /** Timers of disk checks that failed to read the file (one per side). */
  const retryTimer = useRef<Partial<Record<Side, number>>>({});

  const built = useRef<{ left: string; right: string; hunks: number[]; options: DiffOptions } | null>(null);
  const encodings = useRef<{ leftEncoding?: string; rightEncoding?: string }>({});
  const snapRef = useRef(snap);
  const metaRef = useRef(meta);
  const leModRef = useRef(leMod);
  const updateMeta = useCallback((value: typeof meta) => {
    metaRef.current = value;
    setMeta(value);
  }, []);
  const updateLeMod = useCallback((value: typeof leMod) => {
    leModRef.current = value;
    setLeMod(value);
  }, []);
  const isDirty = useCallback(() => {
    const { dirtyLeft, dirtyRight } = snapRef.current;
    return dirtyLeft || dirtyRight || leModRef.current.left || leModRef.current.right;
  }, []);
  const phaseRef = useRef(phase);
  const setPhase = useCallback((value: typeof phase) => {
    phaseRef.current = value;
    setPhaseState(value);
  }, []);
  /** True while a rebuild (re-diff) is running; editors are read-only meanwhile. */
  const busy = useRef(false);
  const saving = useRef(false);
  /** Increments per load so a stale response (older request) is ignored. */
  const loadGen = useRef(0);
  const modeRef = useRef<Mode>(tab.mode);
  modeRef.current = tab.mode;
  const optionsRef = useRef<DiffOptions>(tab.options);
  optionsRef.current = tab.options;
  const settingsRef = useRef({ fontSize, collapseMin, dark, lang, showWhitespace, syntax, missingLinesDisplay });
  settingsRef.current = { fontSize, collapseMin, dark, lang, showWhitespace, syntax, missingLinesDisplay };
  const [langName, setLangName] = useState<string | null>(null);

  // --- Controller lifetime ------------------------------------------------------------------
  useEffect(() => {
    const host = hostRef.current!;
    const s = settingsRef.current;
    const c = new CompareController(host, {
      fontSize: s.fontSize,
      collapseMinLines: s.collapseMin,
      dark: s.dark,
      showWhitespace: s.showWhitespace,
      syntax: s.syntax,
      missingLinesDisplay: s.missingLinesDisplay,
      onRediffFailed: () => toast(useStore.getState().t("options.rediffFailed"), "error"),
      onStaleBlocked: () => toast(useStore.getState().t("options.rediffWait")),
      rediff: (left, right, options) => api.diffText(left, right, options),
      phrases: editorPhrases(s.lang),
      onChange: (snapshot) => {
        snapRef.current = snapshot;
        setSnap(snapshot);
      },
    });
    setCtrl(c);
    return () => {
      loadGen.current++; // drop any in-flight load for the destroyed controller
      c.destroy();
      setCtrl(null);
    };
  }, []);

  /** Redoes postponed disk checks once nothing is loading, saving or rebuilding. */
  const scheduleFlush = useCallback(() => {
    window.setTimeout(() => {
      if (!alive.current || saving.current || busy.current || phaseRef.current === "loading") return;
      for (const side of SIDES) {
        if (!pendingCheck.current[side]) continue;
        pendingCheck.current[side] = false;
        void checkRef.current(side);
      }
    }, 0);
  }, []);

  // --- Loading ------------------------------------------------------------------------------
  const load = useCallback(async () => {
    if (!ctrl || saving.current) return;
    const gen = ++loadGen.current;
    setPhase("loading");
    ctrl.setLocked(true); // nothing typed while the new content is on its way would survive
    try {
      const res = await api.openCompare(tab.left, tab.right, { ...encodings.current, ...optionsRef.current });
      if (gen !== loadGen.current) return; // superseded by a newer load, or the tab was closed
      updateLeMod({ left: false, right: false });
      if (res.left.isBinary || res.right.isBinary) {
        setBinary(res);
        updateMeta({ left: res.left, right: res.right });
        setPhase("binary");
        return;
      }
      setBinary(null);
      updateMeta({ left: res.left, right: res.right });
      built.current = { left: res.left.text, right: res.right.text, hunks: res.hunks, options: optionsRef.current };
      ctrl.build(modeRef.current, res.left.text, res.right.text, res.hunks, true, optionsRef.current);
      setPhase("ready");
      if (res.hunks.length > 0) ctrl.goTo(0);
    } catch (e) {
      if (gen !== loadGen.current) return;
      ctrl.setLocked(false);
      setError(errorMessage(e));
      setPhase("error");
    } finally {
      if (gen === loadGen.current) scheduleFlush();
    }
  }, [ctrl, tab.left, tab.right, setPhase, updateMeta, updateLeMod, scheduleFlush]);

  useEffect(() => {
    void load();
  }, [load]);

  // --- Settings and visibility -------------------------------------------------------------
  useEffect(() => {
    ctrl?.setAppearance(fontSize, dark, editorPhrases(lang));
  }, [ctrl, fontSize, dark, lang]);
  useEffect(() => {
    ctrl?.setShowWhitespace(showWhitespace);
  }, [ctrl, showWhitespace, phase]);
  useEffect(() => {
    ctrl?.setMissingLinesDisplay(missingLinesDisplay);
  }, [ctrl, missingLinesDisplay, phase]);
  useEffect(() => {
    ctrl?.setSyntax(syntax);
  }, [ctrl, syntax]);
  // Each side gets its language from its own file name, then its shebang; loaded on demand.
  // The controller keeps the languages across rebuilds (mode and option switches). The status
  // bar only names a language once it has actually loaded.
  useEffect(() => {
    if (!ctrl || phase !== "ready") return;
    let stale = false;
    const first = (text = "") => text.slice(0, Math.max(0, text.indexOf("\n")) || 200).slice(0, 200);
    setLangName(null);
    // Highlighting is cosmetic: whatever goes wrong here must leave plain text, never an error.
    const plain = () => {
      if (!stale) ctrl.setLanguages(null, null);
    };
    try {
      const descL = detectLanguage(tab.left, first(built.current?.left));
      const descR = detectLanguage(tab.right, first(built.current?.right));
      void Promise.all([descL && loadLanguage(descL), descR && loadLanguage(descR)])
        .then(([l, r]) => {
          if (stale) return;
          ctrl.setLanguages(l || null, r || null);
          const nameL = l && descL ? languageLabel(tab.left, descL) : null;
          const nameR = r && descR ? languageLabel(tab.right, descR) : null;
          setLangName(nameL && nameR && nameL !== nameR ? `${nameL} ↔ ${nameR}` : nameR || nameL);
        })
        .catch(plain);
    } catch {
      plain();
    }
    return () => {
      stale = true;
    };
  }, [ctrl, phase, tab.left, tab.right]);
  useEffect(() => {
    ctrl?.setCollapse(collapseMin);
  }, [ctrl, collapseMin]);
  useEffect(() => {
    if (active && phase === "ready") ctrl?.remeasure();
  }, [active, ctrl, phase]);

  const dirtyLeft = snap.dirtyLeft || leMod.left;
  const dirtyRight = snap.dirtyRight || leMod.right;
  useEffect(() => {
    setDirty(tab.id, dirtyLeft || dirtyRight);
  }, [tab.id, dirtyLeft, dirtyRight, setDirty]);

  // --- Actions ------------------------------------------------------------------------------
  const save = useCallback(async (): Promise<boolean> => {
    if (saving.current || busy.current || phaseRef.current !== "ready" || useStore.getState().dialog) return false;
    saving.current = true;
    saveEpoch.current++;
    try {
      const c = ctrl;
      const m = metaRef.current;
      if (!c || !m) return true;
      // Snapshot first: everything below works on these immutable documents, so text typed while
      // the save is in flight stays dirty instead of being marked as saved.
      const docs = c.getDocs();
      const modified = { ...leModRef.current };
      const sides: Side[] = [];
      if (snapRef.current.dirtyLeft || modified.left) sides.push("left");
      if (snapRef.current.dirtyRight || modified.right) sides.push("right");
      for (const side of sides) {
        const f = m[side];
        if (f.hasDecodeErrors && !(await askConfirm(useStore.getState().t("save.lossy")))) return false;
        try {
          // A mixed-endings file keeps its original per-line endings unless the user picked one.
          const runs = f.mixedLineEndings && !modified[side] ? f.lineEndingRuns : undefined;
          let expected = f.fingerprint;
          for (;;) {
            const result = await api.saveFile(tab[side], docs[side].toString(), f.encoding, f.bom, f.lineEnding, runs, expected);
            if (result.status === "saved") {
              const updated = metaRef.current && { ...metaRef.current, [side]: { ...metaRef.current[side], fingerprint: result.fingerprint } };
              if (updated) updateMeta(updated);
              ignoredFp.current[side] = undefined;
              setExternal((x) => ({ ...x, [side]: undefined }));
              break;
            }
            const tr = useStore.getState().t;
            const choice = await askDirty({
              title: tr("save.conflictTitle"), body: tr("save.conflict", { path: tab[side] }),
              discardLabel: tr("save.reloadSide"), saveLabel: tr("save.overwrite"), safeDefault: true,
            });
            if (choice === "cancel") return false;
            if (choice === "discard") {
              if (busy.current) return false;
              busy.current = true;
              c.setLocked(true);
              try {
                const fresh = await api.openFile(tab[side], encodings.current[side === "left" ? "leftEncoding" : "rightEncoding"]);
                if (fresh.isBinary) throw new Error(useStore.getState().t("file.binaryTitle"));
                const current = c.getDocs();
                const texts = { left: current.left.toString(), right: current.right.toString(), [side]: fresh.text };
                const options = optionsRef.current;
                const hunks = await api.diffText(texts.left, texts.right, options);
                const now = c.getDocs();
                if (!now.left.eq(current.left) || !now.right.eq(current.right)) return false;
                built.current = { ...texts, hunks, options };
                c.build(modeRef.current, texts.left, texts.right, hunks, false, options);
                c.markSaved(side, c.getDocs()[side]);
                const updated = metaRef.current && { ...metaRef.current, [side]: fresh };
                if (updated) updateMeta(updated);
                updateLeMod({ ...leModRef.current, [side]: false });
                ignoredFp.current[side] = undefined;
                setExternal((x) => ({ ...x, [side]: undefined }));
              } catch (e) {
                toast(`${useStore.getState().t("file.loadFailed")}: ${errorMessage(e)}`, "error");
              } finally {
                busy.current = false;
                c.setLocked(false);
              }
              return false;
            }
            expected = result.fingerprint;
          }
        } catch (e) {
          // Keep the local editor snapshot even if the disk changed during the save.
          toast(`${useStore.getState().t("save.failedKept")}: ${errorMessage(e)}`, "error");
          return false;
        }
        c.markSaved(side, docs[side]);
        const cur = metaRef.current?.[side];
        if (modified[side] && cur && cur.lineEnding === f.lineEnding && metaRef.current) {
          // Saved with a single explicit ending: the file is no longer mixed.
          updateLeMod({ ...leModRef.current, [side]: false });
          updateMeta({ ...metaRef.current, [side]: { ...cur, mixedLineEndings: false, lineEndingRuns: undefined } });
        }
      }
      const allSaved = !isDirty();
      if (sides.length && allSaved) toast(useStore.getState().t("save.done"));
      return allSaved;
    } finally { saving.current = false; saveEpoch.current++; scheduleFlush(); }
  }, [ctrl, tab, askConfirm, askDirty, toast, isDirty, updateMeta, updateLeMod, scheduleFlush]);

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    fileTabHandles.set(tab.id, { save: () => saveRef.current(), isSaving: () => saving.current, isDirty });
    return () => {
      // Preserve the latest dirty status if an error unmounts this editor before its
      // normal dirty-state effect runs. The editor's unsaved text cannot be recovered.
      setDirty(tab.id, isDirty());
      fileTabHandles.delete(tab.id);
    };
  }, [tab.id, isDirty, setDirty]);

  // --- External changes (file watching) -----------------------------------------------------
  const otherSide = (side: Side): Side => (side === "left" ? "right" : "left");
  const isSideDirty = (side: Side) => {
    const { dirtyLeft: dl, dirtyRight: dr } = snapRef.current;
    return side === "left" ? dl || leModRef.current.left : dr || leModRef.current.right;
  };

  /**
   * Reloads one side from disk and re-diffs, keeping the other side's edits, the scroll position
   * and the cursor. Callers make sure that dropping both sides' undo history is acceptable.
   * Resolves false if it could not (busy, or the documents changed meanwhile).
   */
  const reloadSide = useCallback(
    async (side: Side): Promise<boolean> => {
      const c = ctrl;
      if (!c || busy.current || saving.current || phaseRef.current !== "ready") return false;
      busy.current = true;
      c.setLocked(true);
      let handoff = false;
      try {
        const fresh = await api.openFile(tab[side], encodings.current[side === "left" ? "leftEncoding" : "rightEncoding"]);
        if (fresh.isBinary) {
          // A full load resets both baselines, which would silently drop the other side's edits.
          if (binaryReloadAction({ otherDirty: isSideDirty(otherSide(side)) }) === "banner") {
            setExternal((x) => ({ ...x, [side]: { kind: "binary", fp: fresh.fingerprint } }));
            return false;
          }
          handoff = true;
          return true;
        }
        const current = c.getDocs();
        const texts = { left: current.left.toString(), right: current.right.toString(), [side]: fresh.text };
        // The tab's current compare options, like every other re-diff. `build` replaces the
        // controller's state wholesale (pending deferred re-diff, alignment pads), so no stale
        // chunks of the old texts can land afterwards.
        const options = optionsRef.current;
        const hunks = await api.diffText(texts.left, texts.right, options);
        const now = c.getDocs();
        if (!now.left.eq(current.left) || !now.right.eq(current.right)) return false;
        if (!sameDiffOptions(options, optionsRef.current)) {
          pendingCheck.current[side] = true; // options changed while waiting: check again afterwards
          return false;
        }
        const top = c.scroller?.scrollTop ?? 0;
        const view = c.captureViewState();
        built.current = { ...texts, hunks, options };
        c.build(modeRef.current, texts.left, texts.right, hunks, false, options);
        c.markSaved(side, c.getDocs()[side]);
        if (view) c.restoreViewState(view);
        const restore = () => {
          const sc = c.scroller;
          if (sc) sc.scrollTop = top;
        };
        restore();
        requestAnimationFrame(restore);
        if (metaRef.current) updateMeta({ ...metaRef.current, [side]: fresh });
        updateLeMod({ ...leModRef.current, [side]: false });
        ignoredFp.current[side] = undefined;
        setExternal((x) => ({ ...x, [side]: undefined }));
        return true;
      } catch (e) {
        toast(`${useStore.getState().t("file.loadFailed")}: ${errorMessage(e)}`, "error");
        return false;
      } finally {
        busy.current = false;
        if (handoff) {
          void load(); // takes over: it locks the editors itself and flushes checks when done
        } else {
          c.setLocked(false);
          scheduleFlush();
        }
      }
    },
    [ctrl, tab, load, toast, updateMeta, updateLeMod, scheduleFlush],
  );

  /** Compares the file on disk with what the editor knows and reacts (see decideExternalChange). */
  const checkExternal = useCallback(
    async (side: Side, attempt = 0): Promise<void> => {
      if (!ctrl || !alive.current) return;
      const blocked = () => saving.current || busy.current || phaseRef.current === "loading";
      // Postponed, not dropped: load, save and rebuild redo the check when they finish.
      if (blocked()) {
        pendingCheck.current[side] = true;
        return;
      }
      const epoch = saveEpoch.current;
      let diskFp: string;
      try {
        diskFp = await api.fileFingerprint(tab[side]);
      } catch {
        // E.g. a sharing violation while another program is still writing: try again shortly,
        // and keep trying at a slower pace instead of giving up on a file that stays unreadable.
        // A permanent error (e.g. no permission) stops after about a minute; the next change
        // notification or window focus starts over.
        if (retryTimer.current[side] === undefined && attempt < 22) {
          retryTimer.current[side] = window.setTimeout(() => {
            retryTimer.current[side] = undefined;
            void checkRef.current(side, attempt + 1);
          }, attempt < 10 ? 500 : 5000);
        }
        return;
      }
      if (!alive.current) return;
      // A save of ours overlapped the read: the fingerprint may predate the one we just stored.
      if (isCheckStale({ epochBefore: epoch, epochNow: saveEpoch.current, busy: blocked() })) {
        pendingCheck.current[side] = true;
        scheduleFlush();
        return;
      }
      const m = metaRef.current;
      if (phaseRef.current !== "ready") {
        if (phaseRef.current === "error" || (m && m[side].fingerprint !== diskFp)) void load();
        return;
      }
      if (!m) return;
      const action = decideExternalChange({
        diskFp,
        knownFp: m[side].fingerprint,
        ignoredFp: ignoredFp.current[side],
        dirty: isSideDirty(side),
        otherDirty: isSideDirty(otherSide(side)),
        hasHistory: ctrl.hasHistory(),
      });
      if (action === "none") return void setExternal((x) => (x[side] ? { ...x, [side]: undefined } : x));
      if (action === "reload") {
        if ((await reloadSide(side)) && activeRef.current && Date.now() - lastReloadToast.current > 2000) {
          lastReloadToast.current = Date.now();
          toast(useStore.getState().t("external.reloaded", { name: basename(tab[side]) }));
        }
        return;
      }
      setExternal((x) => ({ ...x, [side]: { kind: action, fp: diskFp } }));
    },
    [ctrl, tab, load, reloadSide, toast, scheduleFlush],
  );
  checkRef.current = checkExternal;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const side of SIDES) window.clearTimeout(retryTimer.current[side]);
    };
  }, []);

  // Register the files with the backend watcher as early as possible (before the first load
  // finishes) and drop them when the tab goes away.
  useEffect(() => {
    void api.watchFiles(tab.id, [tab.left, tab.right]);
    return () => void api.watchFiles(tab.id, []);
  }, [tab.id, tab.left, tab.right]);

  // Depends on the paths only: the tab object is recreated on every dirty change, and a
  // resubscription could drop an event that arrives in between.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void events
      .onFileChanged(({ path }) => {
        if (tab.left === path) void checkRef.current("left");
        if (tab.right === path) void checkRef.current("right");
      })
      .then((u) => (disposed ? u() : (unlisten = u)));
    // Safety net for changes the watcher has not reported (e.g. while the window was in the
    // background): look again when the window regains focus. This is cheap: the backend hashes
    // a file only if its metadata changed.
    const onFocus = () => {
      if (!activeRef.current) return;
      void checkRef.current("left");
      void checkRef.current("right");
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.left, tab.right]);

  const reloadFromBanner = async (side: Side) => {
    if (busy.current || saving.current || useStore.getState().dialog) return;
    const kind = reloadConfirmKind({ sideDirty: isSideDirty(side), hasHistory: ctrl?.hasHistory() ?? false });
    if (kind) {
      const text = t(kind === "discard" ? "external.reloadConfirm" : "external.historyConfirm");
      if (!(await askConfirm(text, { safeDefault: true }))) return;
    }
    await reloadSide(side);
  };
  const ignoreExternal = (side: Side) => {
    const e = external[side];
    if (e) ignoredFp.current[side] = e.fp;
    setExternal((x) => ({ ...x, [side]: undefined }));
  };

  /**
   * Re-diffs the current (edited) texts through Rust and rebuilds the views. The editors are
   * read-only while waiting, and if the documents still changed, the diff is redone, so no
   * keystroke is lost.
   */
  const rebuild = useCallback(
    async (mode: Mode): Promise<boolean> => {
      if (!ctrl || busy.current || saving.current) return false;
      busy.current = true;
      ctrl.setLocked(true);
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const docs = ctrl.getDocs();
          const texts = { left: docs.left.toString(), right: docs.right.toString() };
          const b = built.current;
          const options = optionsRef.current;
          const hunks =
            b && b.left === texts.left && b.right === texts.right && sameDiffOptions(b.options, options)
              ? b.hunks
              : await api.diffText(texts.left, texts.right, options);
          const now = ctrl.getDocs();
          if (!now.left.eq(docs.left) || !now.right.eq(docs.right)) continue; // changed meanwhile
          built.current = { ...texts, hunks, options };
          ctrl.build(mode, texts.left, texts.right, hunks, false, options);
          ctrl.goTo(0);
          return true;
        }
        toast(useStore.getState().t("file.rebuildBusy"), "error");
        return false;
      } catch (e) {
        toast(errorMessage(e), "error");
        return false;
      } finally {
        busy.current = false;
        ctrl.setLocked(false);
        scheduleFlush();
      }
    },
    [ctrl, toast, scheduleFlush],
  );

  const setMode = async (mode: Mode) => {
    if (mode === ctrl?.currentMode || phase !== "ready" || busy.current || saving.current) return;
    // Rebuilding the views drops the undo history; ask rather than lose it silently.
    if (ctrl?.hasHistory() && !(await askConfirm(t("mode.historyLost")))) return;
    if (await rebuild(mode)) {
      modeRef.current = mode;
      storeSetMode(tab.id, mode);
    }
  };

  /** Toggles comparison options: only the diff is redone, the texts (and unsaved edits) are kept. */
  const changeOptions = async (patch: Partial<DiffOptions>) => {
    if (phase !== "ready" || busy.current || saving.current || useStore.getState().dialog) return;
    // Rebuilding the views drops the undo history; ask rather than lose it silently.
    if (ctrl?.hasHistory() && !(await askConfirm(t("options.historyLost")))) return;
    if (phaseRef.current !== "ready" || busy.current || saving.current) return;
    const previous = optionsRef.current;
    const next = { ...previous, ...patch };
    optionsRef.current = next;
    setDiffOptions(tab.id, next);
    if (!(await rebuild(modeRef.current))) setDiffOptions(tab.id, previous);
  };

  const recompare = useCallback(async () => {
    const ph = phaseRef.current;
    if (ph === "loading" || busy.current || saving.current) return;
    if (ph === "binary" || ph === "error") return void load();
    const le = leModRef.current;
    const dirty = snapRef.current.dirtyLeft || snapRef.current.dirtyRight || le.left || le.right;
    // Unsaved work (text or line ending only) is kept: re-diff instead of reloading from disk.
    if (dirty) await rebuild(modeRef.current);
    else await load();
  }, [load, rebuild]);

  const recompareRef = useRef(recompare);
  recompareRef.current = recompare;
  useEffect(() => {
    recompareHandles.set(tab.id, () => void recompareRef.current());
    return () => {
      recompareHandles.delete(tab.id);
    };
  }, [tab.id]);

  const changeEncoding = async (side: Side, enc: string) => {
    if (busy.current || saving.current) return;
    if ((dirtyLeft || dirtyRight) && !(await askConfirm(t("reload.confirm")))) return;
    if (busy.current || saving.current) return;
    encodings.current = { ...encodings.current, [side === "left" ? "leftEncoding" : "rightEncoding"]: enc };
    await load();
  };

  const changeLineEnding = (side: Side, le: LineEnding) => {
    if (busy.current || useStore.getState().dialog) return;
    const m = metaRef.current;
    if (!m || m[side].lineEnding === le) return;
    updateMeta({ ...m, [side]: { ...m[side], lineEnding: le } });
    updateLeMod({ ...leModRef.current, [side]: true });
  };

  const copy = (dir: CopyDir) => ctrl?.copyCurrent(dir);

  const swapSides = async () => {
    const blocked = () => !alive.current || phaseRef.current === "loading" || busy.current || saving.current;
    if (blocked() || useStore.getState().dialog || tab.left === tab.right) return;
    if (dirtyAny && !(await askConfirm(t("reload.confirm")))) return;
    if (blocked()) return;
    const prev = encodings.current;
    encodings.current = { leftEncoding: prev.rightEncoding, rightEncoding: prev.leftEncoding };
    setExternal({});
    ignoredFp.current = {};
    setPhase("loading");
    ctrl?.setLocked(true);
    updateMeta(null);
    useStore.getState().swapTabSides(tab.id);
  };

  // --- Shortcuts (active tab only) ----------------------------------------------------------
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (phase !== "ready" || !ctrl || e.defaultPrevented || e.isComposing || useStore.getState().dialog) return;
      const k = e.key;
      const mod = isMod(e) && !hasForeignMod(e);
      const control = mod && !e.altKey && !e.shiftKey;
      const letter = k.toLowerCase();
      let handled = true;
      if ((control && letter === "n") || k === "F8" || (e.altKey && !mod && k === "ArrowDown")) ctrl.next();
      else if ((control && letter === "p") || k === "F7" || (e.altKey && !mod && k === "ArrowUp")) ctrl.prev();
      else if (control && (letter === "r" || letter === "l")) {
        if (!e.repeat) ctrl.copyCurrent(letter === "r" ? "ltr" : "rtl");
      }
      else if (e.altKey && mod && k === "ArrowRight") ctrl.copyAll("ltr");
      else if (e.altKey && mod && k === "ArrowLeft") ctrl.copyAll("rtl");
      else if (e.altKey && !mod && k === "ArrowRight") ctrl.copyCurrent("ltr");
      else if (e.altKey && !mod && k === "ArrowLeft") ctrl.copyCurrent("rtl");
      else if (mod && e.shiftKey && k.toLowerCase() === "u") void setMode(modeRef.current === "split" ? "unified" : "split");
      else if (mod && !e.shiftKey && k.toLowerCase() === "s") void saveRef.current();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, phase, ctrl]);

  const activeOptions = OPTION_ITEMS.filter(([key]) => tab.options[key]);
  const markerVersion = snap.layoutVersion;
  const ready = phase === "ready";
  const dirtyAny = dirtyLeft || dirtyRight;
  const diffText = useMemo(
    () =>
      snap.chunkCount === 0
        ? t("toolbar.noDiff")
        : t("toolbar.diffCount", { cur: snap.current < 0 ? "-" : snap.current + 1, total: snap.chunkCount }),
    [snap.chunkCount, snap.current, t],
  );

  const sideHeader = (side: Side) => {
    const f = meta?.[side];
    const sideLabel = t(side === "left" ? "welcome.left" : "welcome.right");
    const { dir, name } = splitPath(tab[side]);
    const shortDir = dir.length > 1 ? shortenPath(dir.slice(0, -1), 36) + dir.slice(-1) : dir;
    return (
      <div className={styles.fileHeader} key={side}>
        {tab.mode === "unified" && (
          <span className={styles.fileRole}>{t(side === "left" ? "file.unifiedBase" : "file.unifiedCompared")}</span>
        )}
        <span className={styles.path} title={tab[side]}>
          {shortDir && <span className={styles.pathDir}>{shortDir}</span>}
          <span className={styles.pathName}>{name}</span>
        </span>
        {f && !f.isBinary && (
          <>
            <select
              className={`select ${styles.mini}`}
              value={f.encoding}
              disabled={!ready}
              title={t("file.encoding")}
              aria-label={`${sideLabel} ${t("file.encoding")}`}
              onChange={(e) => void changeEncoding(side, e.target.value)}
            >
              {(ENCODINGS.includes(f.encoding) ? ENCODINGS : [f.encoding, ...ENCODINGS]).map((e) => (
                <option key={e} value={e}>{e}{e === f.encoding && f.bom ? " BOM" : ""}</option>
              ))}
            </select>
            <select
              className={`select ${styles.mini}`}
              value={f.lineEnding}
              disabled={!ready}
              title={`${t("file.lineEnding")}${f.mixedLineEndings ? ` (${t("file.mixed")})` : ""}`}
              aria-label={`${sideLabel} ${t("file.lineEnding")}`}
              onChange={(e) => changeLineEnding(side, e.target.value as LineEnding)}
            >
              {LINE_ENDINGS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            {(side === "left" ? dirtyLeft : dirtyRight) && <span className={styles.dot} title={t("status.dirty")}>●</span>}
          </>
        )}
      </div>
    );
  };

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div className={styles.segment}>
          <button className={`btn ${tab.mode === "split" ? "active" : ""}`} disabled={!ready} onClick={() => void setMode("split")}>{t("toolbar.split")}</button>
          <button className={`btn ${tab.mode === "unified" ? "active" : ""}`} disabled={!ready} onClick={() => void setMode("unified")}>{t("toolbar.unified")}</button>
        </div>
        <span className="sep" />
        <OptionsMenu
          label={t("options.compare")}
          title={t("options.compareTitle")}
          disabled={!ready}
          badge={activeOptions.length}
          badgeSuffix={t("options.badgeSuffix")}
          items={OPTION_ITEMS.map(([key, label, hint]) => ({ key, label: t(label), hint: t(hint), checked: tab.options[key] }))}
          onToggle={(key) => void changeOptions({ [key]: !tab.options[key as keyof DiffOptions] })}
        />
        <OptionsMenu
          label={t("options.display")}
          title={t("options.displayTitle")}
          disabled={!ready}
          items={[
            { key: "showWhitespace", label: t("options.showWhitespace"), hint: t("options.showWhitespaceTitle"), checked: showWhitespace },
            { key: "syntaxHighlight", label: t("options.syntax"), hint: t("options.syntaxTitle"), checked: syntax },
          ]}
          radioGroups={[
            {
              key: "missingLinesDisplay",
              label: t("options.missingLines"),
              hint: t("options.missingLinesTitle"),
              value: missingLinesDisplay,
              choices: [
                { value: "none", label: t("options.missingLines.none") },
                { value: "box", label: t("options.missingLines.box") },
                { value: "label", label: t("options.missingLines.label") },
              ],
              onChange: (value) => void updateSettings({ missingLinesDisplay: value as MissingLinesDisplay }),
            },
          ]}
          onToggle={(key) =>
            void updateSettings(key === "syntaxHighlight" ? { syntaxHighlight: !syntax } : { showWhitespace: !showWhitespace })
          }
        />
        <span className="sep" />
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0} onClick={() => ctrl?.prev()} aria-label={t("toolbar.prev")} title={t("toolbar.prev")}><IconArrowUp size={14} /></button>
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0} onClick={() => ctrl?.next()} aria-label={t("toolbar.next")} title={t("toolbar.next")}><IconArrowDown size={14} /></button>
        <span className={styles.diffCount}>{ready ? diffText : ""}</span>
        {ready && (snap.stats.added > 0 || snap.stats.deleted > 0 || snap.stats.modified > 0) && (
          <span className={styles.diffStats} aria-label={t("toolbar.statsLabel", { ...snap.stats })}>
            {snap.stats.added > 0 && <span className={styles.statAdd}>+{snap.stats.added}</span>}
            {snap.stats.deleted > 0 && <span className={styles.statDel}>−{snap.stats.deleted}</span>}
            {snap.stats.modified > 0 && <span className={styles.statMod}>~{snap.stats.modified}</span>}
          </span>
        )}
        <span className="sep" />
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0 || snap.rediffPending} onClick={() => copy("ltr")} aria-label={t("toolbar.copyRight")} title={t("toolbar.copyRight")}><IconArrowRight size={14} /></button>
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0 || snap.rediffPending} onClick={() => copy("rtl")} aria-label={t("toolbar.copyLeft")} title={t("toolbar.copyLeft")}><IconArrowLeft size={14} /></button>
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0 || snap.rediffPending} onClick={() => ctrl?.copyAll("ltr")} aria-label={t("toolbar.allRight")} title={t("toolbar.allRight")}><IconDoubleArrowRight size={14} /></button>
        <button className="btn icon" disabled={!ready || snap.chunkCount === 0 || snap.rediffPending} onClick={() => ctrl?.copyAll("rtl")} aria-label={t("toolbar.allLeft")} title={t("toolbar.allLeft")}><IconDoubleArrowLeft size={14} /></button>
        <span className="sep" />
        <button className="btn icon" disabled={!ready || !snap.canUndo} onClick={() => ctrl?.undo()} aria-label={t("toolbar.undo")} title={t("toolbar.undo")}><IconUndo size={14} /></button>
        <button className="btn icon" disabled={!ready || !snap.canRedo} onClick={() => ctrl?.redo()} aria-label={t("toolbar.redo")} title={t("toolbar.redo")}><IconRedo size={14} /></button>
        <button className={`btn ${ready && dirtyAny ? "primary" : ""}`} disabled={!ready || !dirtyAny} onClick={() => void save()} title={t("toolbar.save")}>{t("toolbar.saveLabel")}</button>
        <button className="btn icon" disabled={phase === "loading"} onClick={() => void recompare()} aria-label={t("toolbar.recompare")} title={t("toolbar.recompare")}><IconRefresh size={14} /></button>
        {tab.mode === "unified" && (
          <button className="btn icon" disabled={phase === "loading" || tab.left === tab.right} onClick={() => void swapSides()} aria-label={t("toolbar.swap")} title={t("toolbar.swap")}><IconSwap size={14} /></button>
        )}
      </div>

      <div className={`${styles.headers} ${tab.mode === "split" ? styles.splitHeaders : ""}`}>
        {sideHeader("left")}
        {tab.mode === "split" && (
          <div className={styles.headerGutter}>
            <button
              className={`btn icon ${styles.swapBtn}`}
              disabled={phase === "loading" || tab.left === tab.right}
              onClick={() => void swapSides()}
              aria-label={t("toolbar.swap")}
              title={t("toolbar.swap")}
            >
              <IconSwap size={13} />
            </button>
          </div>
        )}
        {sideHeader("right")}
        {tab.mode === "split" && <div className={styles.headerMinimap} aria-hidden="true" />}
      </div>

      <div className={styles.banners} role="status">
        {SIDES.map((side) => {
          const e = external[side];
          if (!e) return null;
          const label = `${t(side === "left" ? "welcome.left" : "welcome.right")} · ${basename(tab[side])}`;
          const message =
            e.kind === "deleted" ? t("external.deleted") : e.kind === "binary" ? t("external.binary") : t("external.changed");
          return (
            <div key={side} className={styles.banner}>
              <span className={styles.bannerText} title={tab[side]}>{label}: {message}</span>
              {e.kind === "changed" && (
                <button className="btn" aria-label={`${t("external.reload")}: ${label}`} onClick={() => void reloadFromBanner(side)}>
                  {t("external.reload")}
                </button>
              )}
              <button className="btn" aria-label={`${t("external.ignore")}: ${label}`} onClick={() => ignoreExternal(side)}>
                {t("external.ignore")}
              </button>
            </div>
          );
        })}
      </div>

      {meta && (meta.left.hasDecodeErrors || meta.right.hasDecodeErrors) && (
        <div className={styles.warn}>{t("file.decodeErrors")}</div>
      )}

      <div className={styles.body}>
        <div ref={hostRef} className={styles.editor} style={{ visibility: ready ? "visible" : "hidden" }} />
        {ready && <Minimap ctrl={ctrl} version={markerVersion} mode={tab.mode} />}
        {phase === "loading" && <div className={styles.overlay}>{t("file.loading")}</div>}
        {phase === "error" && (
          <div className={styles.overlay}>
            <strong>{t("file.loadFailed")}</strong>
            <span className="muted">{error}</span>
            <button className="btn" onClick={() => void load()}>{t("file.retry")}</button>
          </div>
        )}
        {phase === "binary" && binary && (
          <div className={styles.overlay}>
            <strong>{t("file.binaryTitle")}</strong>
            <span>
              {binary.identical === true
                ? t("file.binaryIdentical")
                : binary.identical === false
                  ? t("file.binaryDifferent")
                  : t("file.binaryUnknown")}
            </span>
            <span className="muted">{formatSize(binary.left.size)} / {formatSize(binary.right.size)}</span>
          </div>
        )}
      </div>

      <div className={styles.status}>
        <div className={styles.statusDetails}>
          <span>{t("status.cursor", { line: snap.line, col: snap.col })}</span>
          {ready && activeOptions.length > 0 && (
            <span title={t("options.compareTitle")}>
              {t("options.active", { list: activeOptions.map(([, label]) => t(label)).join(", ") })}
            </span>
          )}
          {ready && snap.chunkCount === 0 && <span>{t("file.identical")}</span>}
          {tab.mode === "unified" && ready && <span className="muted">{t("file.unifiedNote")}</span>}
        </div>
        <div className={styles.statusMeta}>
          {ready && syntax && langName && (
            <span className="muted" title={ctrl?.syntaxDisabledBySize ? t("syntax.tooBig") : undefined}>
              {ctrl?.syntaxDisabledBySize ? t("syntax.tooBig") : t("syntax.language", { name: langName })}
            </span>
          )}
          {dirtyAny && <span className={styles.dot}>● {t("status.dirty")}</span>}
        </div>
      </div>
    </div>
  );
}
