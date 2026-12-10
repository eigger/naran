export function basename(p: string): string {
  const t = p.replace(/[\\/]+$/, "");
  const i = Math.max(t.lastIndexOf("\\"), t.lastIndexOf("/"));
  return i >= 0 ? t.slice(i + 1) : t;
}

/** Splits a file path into its parent directory (keeping trailing separator) and file name. */
export function splitPath(p: string): { dir: string; name: string } {
  const trimmed = p.replace(/[\\/]+$/, "");
  if (!trimmed) return { dir: "", name: p };
  const i = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (i < 0) return { dir: "", name: trimmed };
  return { dir: trimmed.slice(0, i + 1), name: trimmed.slice(i + 1) };
}

export function joinPath(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  return root.replace(/[\\/]+$/, "") + sep + rel.split("/").join(sep);
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatDate(ms: number | null): string {
  if (ms == null) return "";
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function errorMessage(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
}

/** Shortens a long path to about `max` characters, keeping the root and the trailing segments. */
export function shortenPath(p: string, max = 52): string {
  if (p.length <= max) return p;
  const sep = p.includes("\\") ? "\\" : "/";
  const parts = p.split(/[\\/]/);
  if (parts.length < 3) return "…" + p.slice(p.length - (max - 1));
  const head = parts[0] === "" ? sep + (parts[1] ?? "") : parts[0];
  const tail: string[] = [];
  let used = head.length + 3;
  for (let i = parts.length - 1; i > 0; i--) {
    const cost = parts[i].length + 1;
    if (tail.length > 0 && used + cost > max) break;
    tail.unshift(parts[i]);
    used += cost;
  }
  const out = `${head}${sep}…${sep}${tail.join(sep)}`;
  return out.length < p.length ? out : p;
}

/** Locale aware relative time such as "3분 전" / "3 minutes ago". */
export function relativeTime(ms: number, now: number, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const sec = Math.round((Math.min(ms, now) - now) / 1000); // never "in the future"
  const abs = Math.abs(sec);
  if (abs < 45) return rtf.format(0, "second");
  if (abs < 3600) return rtf.format(Math.round(sec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(sec / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(sec / 86400), "day");
  if (abs < 86400 * 365) return rtf.format(Math.round(sec / (86400 * 30)), "month");
  return rtf.format(Math.round(sec / (86400 * 365)), "year");
}
