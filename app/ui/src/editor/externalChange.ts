/** What to do about a file that may have changed on disk behind an open compare tab. */
export type ExternalAction = "none" | "reload" | "changed" | "deleted";

export interface ExternalInput {
  /** Fingerprint of the file on disk right now ("missing" when it does not exist). */
  diskFp: string;
  /** Fingerprint of the content the editor was loaded from or last saved as. */
  knownFp: string;
  /** Fingerprint the user chose to ignore earlier, if any. */
  ignoredFp?: string;
  /** The side has unsaved edits (text or line ending). */
  dirty: boolean;
  /** The other side has unsaved edits (text or line ending). */
  otherDirty?: boolean;
  /** Either editor has undo or redo history. */
  hasHistory?: boolean;
}

/**
 * Decides the reaction to a change notification. Comparing fingerprints instead of trusting the
 * notification is what keeps Naran's own saves quiet: after a save the known fingerprint is the
 * saved one, so the echo of that write matches and nothing happens.
 *
 * A reload rebuilds both views, which drops the undo history, selection and focus of both. So it
 * happens on its own only when nothing can be lost: neither side has unsaved edits and there is
 * no history. Otherwise the user is asked ("changed"), and a deleted file is only reported.
 */
export function decideExternalChange({
  diskFp,
  knownFp,
  ignoredFp,
  dirty,
  otherDirty = false,
  hasHistory = false,
}: ExternalInput): ExternalAction {
  if (diskFp === knownFp || diskFp === ignoredFp) return "none";
  if (diskFp === "missing") return "deleted";
  return dirty || otherDirty || hasHistory ? "changed" : "reload";
}

/** Which confirmation the "Reload" button needs: edits are discarded, or only history is lost. */
export function reloadConfirmKind(opts: { sideDirty: boolean; hasHistory: boolean }): "discard" | "history" | null {
  if (opts.sideDirty) return "discard";
  return opts.hasHistory ? "history" : null;
}

/**
 * A side turned into a binary file. A full reload (both sides, baselines reset) is only safe
 * when the other side has nothing unsaved; otherwise just report it.
 */
export function binaryReloadAction(opts: { otherDirty: boolean }): "full" | "banner" {
  return opts.otherDirty ? "banner" : "full";
}

/**
 * Whether a disk check must be redone: its fingerprint may predate our own save (a save started
 * or finished while the file was being read), or an editor operation is running right now.
 */
export function isCheckStale(opts: { epochBefore: number; epochNow: number; busy: boolean }): boolean {
  return opts.busy || opts.epochBefore !== opts.epochNow;
}
