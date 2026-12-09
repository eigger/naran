import { describe, expect, it } from "vitest";
import { binaryReloadAction, decideExternalChange, isCheckStale, reloadConfirmKind } from "./externalChange";

describe("decideExternalChange", () => {
  it("ignores the echo of our own save (disk matches the known fingerprint)", () => {
    expect(decideExternalChange({ diskFp: "a", knownFp: "a", dirty: false })).toBe("none");
    expect(decideExternalChange({ diskFp: "a", knownFp: "a", dirty: true })).toBe("none");
  });

  it("reloads on its own only when nothing can be lost", () => {
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", dirty: false })).toBe("reload");
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", dirty: false, otherDirty: false, hasHistory: false })).toBe("reload");
  });

  it("asks before touching a side with unsaved edits", () => {
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", dirty: true })).toBe("changed");
  });

  it("asks when the other side has unsaved edits (a rebuild would wipe its history and selection)", () => {
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", dirty: false, otherDirty: true })).toBe("changed");
  });

  it("asks when either side has undo history, even if everything is saved", () => {
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", dirty: false, hasHistory: true })).toBe("changed");
  });

  it("reports a deleted file instead of reloading it, even when clean", () => {
    expect(decideExternalChange({ diskFp: "missing", knownFp: "a", dirty: false })).toBe("deleted");
    expect(decideExternalChange({ diskFp: "missing", knownFp: "a", dirty: true })).toBe("deleted");
  });

  it("stays quiet about a state the user chose to ignore, but not a newer one", () => {
    expect(decideExternalChange({ diskFp: "b", knownFp: "a", ignoredFp: "b", dirty: true })).toBe("none");
    expect(decideExternalChange({ diskFp: "missing", knownFp: "a", ignoredFp: "missing", dirty: false })).toBe("none");
    expect(decideExternalChange({ diskFp: "c", knownFp: "a", ignoredFp: "b", dirty: true })).toBe("changed");
  });

  it("clears a pending report when the file returns to the known content", () => {
    expect(decideExternalChange({ diskFp: "a", knownFp: "a", ignoredFp: "b", dirty: true })).toBe("none");
  });
});

describe("reloadConfirmKind", () => {
  it("warns about discarded edits first, then about lost history, else not at all", () => {
    expect(reloadConfirmKind({ sideDirty: true, hasHistory: true })).toBe("discard");
    expect(reloadConfirmKind({ sideDirty: false, hasHistory: true })).toBe("history");
    expect(reloadConfirmKind({ sideDirty: false, hasHistory: false })).toBeNull();
  });
});

describe("binaryReloadAction", () => {
  it("never reloads both sides over unsaved edits on the other side", () => {
    expect(binaryReloadAction({ otherDirty: true })).toBe("banner");
    expect(binaryReloadAction({ otherDirty: false })).toBe("full");
  });
});

describe("isCheckStale", () => {
  it("retries a check that overlapped one of our own saves", () => {
    expect(isCheckStale({ epochBefore: 4, epochNow: 4, busy: false })).toBe(false);
    expect(isCheckStale({ epochBefore: 4, epochNow: 5, busy: false })).toBe(true);
    expect(isCheckStale({ epochBefore: 4, epochNow: 4, busy: true })).toBe(true);
  });
});
