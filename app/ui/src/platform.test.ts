import { describe, expect, it } from "vitest";
import { detectMac, formatShortcuts, hasForeignMod, isMod } from "./platform";

describe("platform", () => {
  it("detects macOS", () => {
    expect(detectMac({ platform: "MacIntel" })).toBe(true);
    expect(detectMac({ userAgentData: { platform: "macOS" }, platform: "x" })).toBe(true);
    expect(detectMac({ platform: "Win32" })).toBe(false);
    expect(detectMac({ userAgent: "X11; Linux x86_64" })).toBe(false);
  });
  it("uses Cmd on mac and Ctrl elsewhere", () => {
    expect(isMod({ ctrlKey: false, metaKey: true }, true)).toBe(true);
    expect(isMod({ ctrlKey: true, metaKey: false }, true)).toBe(false);
    expect(isMod({ ctrlKey: true, metaKey: false }, false)).toBe(true);
    expect(isMod({ ctrlKey: false, metaKey: true }, false)).toBe(false);
    expect(hasForeignMod({ ctrlKey: true, metaKey: false }, true)).toBe(true);
    expect(hasForeignMod({ ctrlKey: false, metaKey: true }, false)).toBe(true);
  });
  it("formats shortcut labels", () => {
    const s = "저장 (Ctrl+S, 모두 저장 Ctrl+Shift+S) Ctrl+Alt+→ Alt+↓";
    expect(formatShortcuts(s, false)).toBe(s);
    expect(formatShortcuts(s, true)).toBe("저장 (⌘S, 모두 저장 ⌘⇧S) ⌘⌥→ ⌥↓");
  });
});
