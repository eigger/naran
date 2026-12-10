import type { ChangeSpec, Text } from "@codemirror/state";
import type { AlignedLines } from "./splitRows";

export type LineSide = "a" | "b";
export type RowCopyDir = "ltr" | "rtl";

/** Restrict a change to rows selected in either document, including one-sided rows. */
export function rowCopySpecs(
  aligned: readonly AlignedLines[], left: Text, right: Text,
  side: LineSide, from: number, to: number, dir: RowCopyDir,
): ChangeSpec[] {
  const source = dir === "ltr" ? left : right;
  const target = dir === "ltr" ? right : left;
  const groups: { from: number; to: number; insert: string[] }[] = [];
  for (const [aFrom, aTo, bFrom, bTo] of aligned) {
    const [start, end] = side === "a" ? [aFrom, aTo] : [bFrom, bTo];
    if (start >= to) break;
    const first = Math.max(start, from) - start;
    const last = Math.min(end, to) - start;
    if (first >= last) continue;

    const l = aFrom === aTo ? [aFrom, aTo] : [aFrom + first, aFrom + last];
    const r = bFrom === bTo ? [bFrom, bTo] : [bFrom + first, bFrom + last];
    const [[sf, st], [df, dt]] = dir === "ltr" ? [l, r] : [r, l];
    let group = groups.at(-1);
    if (group?.to === df) {
      group.to = dt;
    } else {
      group = { from: df, to: dt, insert: [] };
      groups.push(group);
    }
    if (sf < st) group.insert.push(source.sliceString(source.line(sf + 1).from, source.line(st).to));
  }

  return groups.map(({ from, to, insert }) => {
    const text = insert.join("\n");
    if (target.length === 0) return { from: 0, to: 0, insert: text };
    if (from === to) {
      if (from === target.lines) return { from: target.length, insert: "\n" + text };
      return { from: target.line(from + 1).from, insert: text + "\n" };
    }
    const start = target.line(from + 1).from;
    if (insert.length) return { from: start, to: target.line(to).to, insert: text };
    if (to === target.lines) return { from: from > 0 ? start - 1 : start, to: target.length };
    return { from: start, to: target.line(to + 1).from };
  });
}
