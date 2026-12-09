// Fast line-level diff in JS, used ONLY for re-diffing regions after edits (the initial diff
// always comes from Rust imara-diff). CodeMirror's built-in char diff takes seconds on blocks of
// thousands of lines, so edits inside big changed blocks go through this instead.
//
// Pipeline: trim common prefix/suffix -> drop lines that exist on one side only (they can never
// match) -> Myers on the remaining line ids with a cost cap -> patience-style anchors when the
// cap is hit. A gap without any anchor becomes one honest replace hunk (nothing in it matches).

/** Max edit distance explored by Myers before falling back to patience anchors. */
const MYERS_MAX_D = 700;

/** Flat hunks `[aStart, aEnd, bStart, bEnd, ...]`, 0-based line indices, end exclusive. */
export function diffLineArrays(a: readonly string[], b: readonly string[]): number[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const aEnd = a.length - e;
  const bEnd = b.length - e;
  if (s === aEnd && s === bEnd) return [];

  // Line ids for the middle part; lines present on one side only are discarded.
  const ids = new Map<string, number>();
  const countA: number[] = [];
  const countB: number[] = [];
  const idOf = (line: string) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
      countA.push(0);
      countB.push(0);
    }
    return id;
  };
  const midA = new Array<number>(aEnd - s);
  const midB = new Array<number>(bEnd - s);
  for (let i = s; i < aEnd; i++) countA[(midA[i - s] = idOf(a[i]))]++;
  for (let j = s; j < bEnd; j++) countB[(midB[j - s] = idOf(b[j]))]++;

  const ra: number[] = [];
  const ia: number[] = [];
  const rb: number[] = [];
  const ib: number[] = [];
  midA.forEach((id, i) => {
    if (countB[id] > 0) {
      ra.push(id);
      ia.push(i + s);
    }
  });
  midB.forEach((id, j) => {
    if (countA[id] > 0) {
      rb.push(id);
      ib.push(j + s);
    }
  });

  // Matched pairs as indices into the reduced arrays.
  const pairs = ra.length && rb.length ? matchPairs(ra, rb) : [];

  const hunks: number[] = [];
  let pa = s;
  let pb = s;
  for (const [x, y] of pairs) {
    const ma = ia[x];
    const mb = ib[y];
    if (ma > pa || mb > pb) hunks.push(pa, ma, pb, mb);
    pa = ma + 1;
    pb = mb + 1;
  }
  if (aEnd > pa || bEnd > pb) hunks.push(pa, aEnd, pb, bEnd);
  return hunks;
}

/** Convenience wrapper on texts. Lines are split on "\n" only (the CodeMirror convention). */
export function diffLines(a: string, b: string): number[] {
  return diffLineArrays(a.split("\n"), b.split("\n"));
}

type Pair = [number, number];

function matchPairs(a: readonly number[], b: readonly number[]): Pair[] {
  const m = myers(a, 0, a.length, b, 0, b.length, MYERS_MAX_D);
  if (m) return m;
  if (typeof console !== "undefined" && import.meta.env?.DEV) {
    console.debug("[lineDiff] Myers cost cap hit; using patience anchors", a.length, b.length);
  }
  return patience(a, 0, a.length, b, 0, b.length);
}

/**
 * Myers O(ND) shortest edit script over `a[a0..a1)` and `b[b0..b1)`. Returns the matched
 * index pairs, or null if more than `maxD` edits would be needed.
 */
function myers(
  a: readonly number[],
  a0: number,
  a1: number,
  b: readonly number[],
  b0: number,
  b1: number,
  maxD: number,
): Pair[] | null {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 || m === 0) return [];
  const max = Math.min(n + m, maxD);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice()); // frontier before round d
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x === n && y === m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;
  // Backtrack through the saved frontiers; every diagonal step is a match.
  const pairs: Pair[] = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    const pv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && pv[offset + k - 1] < pv[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = pv[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      pairs.push([a0 + x, b0 + y]);
    }
    x = prevX;
    y = prevY;
  }
  return pairs.reverse();
}

/**
 * Patience-style fallback: lines occurring exactly once on both sides are anchors; the longest
 * increasing subsequence of anchors is kept, gaps are solved with Myers (still capped) and
 * left as replace hunks when even that is too expensive.
 */
function patience(
  a: readonly number[],
  a0: number,
  a1: number,
  b: readonly number[],
  b0: number,
  b1: number,
): Pair[] {
  // Trim equal edges of the gap first.
  const pairs: Pair[] = [];
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs.push([a0++, b0++]);
  const tail: Pair[] = [];
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push([--a1, --b1]);
  tail.reverse();
  if (a0 < a1 && b0 < b1) {
    const posA = new Map<number, number>(); // id -> index, -1 when repeated
    for (let i = a0; i < a1; i++) posA.set(a[i], posA.has(a[i]) ? -1 : i);
    const posB = new Map<number, number>();
    for (let j = b0; j < b1; j++) posB.set(b[j], posB.has(b[j]) ? -1 : j);
    // Anchors in order of b.
    const anchors: Pair[] = [];
    for (let j = b0; j < b1; j++) {
      const i = posA.get(b[j]);
      if (i !== undefined && i >= 0 && posB.get(b[j]) === j) anchors.push([i, j]);
    }
    const chain = lis(anchors);
    if (chain.length === 0) {
      const direct = myers(a, a0, a1, b, b0, b1, MYERS_MAX_D);
      if (direct) pairs.push(...direct);
    } else {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of chain) {
        pairs.push(...gap(a, pa, i, b, pb, j));
        pairs.push([i, j]);
        pa = i + 1;
        pb = j + 1;
      }
      pairs.push(...gap(a, pa, a1, b, pb, b1));
    }
  }
  return pairs.concat(tail);
}

function gap(a: readonly number[], a0: number, a1: number, b: readonly number[], b0: number, b1: number): Pair[] {
  if (a0 >= a1 || b0 >= b1) return [];
  if (a1 - a0 + (b1 - b0) <= 64) return myers(a, a0, a1, b, b0, b1, 64) ?? [];
  // Recurse only while it makes progress; patience always shrinks the problem.
  const direct = myers(a, a0, a1, b, b0, b1, 200);
  return direct ?? patience(a, a0, a1, b, b0, b1);
}

/** Longest increasing subsequence by the first coordinate (input is ordered by the second). */
function lis(anchors: readonly Pair[]): Pair[] {
  const tails: number[] = []; // index into anchors of the smallest tail per length
  const prev = new Array<number>(anchors.length).fill(-1);
  for (let i = 0; i < anchors.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (anchors[tails[mid]][0] < anchors[i][0]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out: Pair[] = [];
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.push(anchors[i]);
  return out.reverse();
}
