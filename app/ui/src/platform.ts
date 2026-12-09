/** Platform detection and keyboard-modifier helpers (Cmd on macOS, Ctrl elsewhere). */

type NavigatorLike = { userAgentData?: { platform?: string }; platform?: string; userAgent?: string };

export function detectMac(nav: NavigatorLike | undefined = typeof navigator === "undefined" ? undefined : navigator): boolean {
  const p = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "";
  return /mac|iphone|ipad/i.test(p);
}

export const isMac = detectMac();

type ModEvent = Pick<KeyboardEvent, "ctrlKey" | "metaKey">;

/** True when the platform's primary modifier is held: Cmd on macOS (without Ctrl), Ctrl elsewhere. */
export function isMod(e: ModEvent, mac: boolean = isMac): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
}

/** True when the modifier that is NOT primary on this platform is held (Ctrl on macOS, Meta/Win elsewhere). */
export function hasForeignMod(e: ModEvent, mac: boolean = isMac): boolean {
  return mac ? e.ctrlKey : e.metaKey;
}

const MAC_SYMBOLS: Record<string, string> = { Ctrl: "⌘", Shift: "⇧", Alt: "⌥" };

/**
 * Rewrites shortcut hints such as "Ctrl+Shift+S" to "⌘⇧S" on macOS.
 * Other platforms get the text back unchanged.
 */
export function formatShortcuts(text: string, mac: boolean = isMac): string {
  if (!mac) return text;
  return text.replace(/\b((?:Ctrl|Shift|Alt)\+)+/g, (m) =>
    m.split("+").filter(Boolean).map((k) => MAC_SYMBOLS[k] ?? k).join(""));
}
