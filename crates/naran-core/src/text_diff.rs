//! Line level diff using `imara-diff` (Histogram). Always used, regardless of file size.
//! Lines are split at `\n` only (CodeMirror convention: `"a\n"` is 2 lines).
//! Word level highlighting is done in the UI, only inside changed hunks.

use std::ops::Range;

#[cfg(test)]
use imara_diff::diff;
use imara_diff::intern::{InternedInput, Token};
use imara_diff::{diff_with_tokens, Algorithm};
use serde::{Deserialize, Serialize};

/// A changed region. Line numbers are 0-based, end exclusive.
/// `a_*` refer to the left text, `b_*` to the right text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub a_start: u32,
    pub a_end: u32,
    pub b_start: u32,
    pub b_end: u32,
}

impl Hunk {
    pub fn removed(&self) -> u32 {
        self.a_end - self.a_start
    }
    pub fn added(&self) -> u32 {
        self.b_end - self.b_start
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStats {
    pub hunks: u32,
    /// Lines only on the left side (deleted or replaced).
    pub removed: u32,
    /// Lines only on the right side (inserted or replaced).
    pub added: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    pub hunks: Vec<Hunk>,
    pub stats: DiffStats,
}

impl DiffResult {
    /// Flat `[a_start, a_end, b_start, b_end, ...]` form used by the IPC and by
    /// `MergeView`'s `diffConfig.override`.
    pub fn to_flat(&self) -> Vec<u32> {
        let mut v = Vec::with_capacity(self.hunks.len() * 4);
        for h in &self.hunks {
            v.extend_from_slice(&[h.a_start, h.a_end, h.b_start, h.b_end]);
        }
        v
    }
}

/// Computes the line diff between two LF-normalized texts.
///
/// Line convention (identical to CodeMirror's `Text`): a text is split at every `\n`, so
/// `"a\n"` has **2 lines** (`"a"` and `""`), `""` has 1 line, and `"x\na"` vs `"x\na\n"` differ
/// by an inserted empty last line. Hunk line numbers are therefore directly usable as
/// CodeMirror line indexes (0-based); `a_end`/`b_end` never exceed the editor's line count.
pub fn diff_lines(a: &str, b: &str) -> DiffResult {
    let mut input: InternedInput<&str> = InternedInput::default();
    input.update_before(a.split('\n'));
    input.update_after(b.split('\n'));
    let mut hunks = Vec::new();
    let mut stats = DiffStats::default();
    diff_segmented(&input, |a0, a1, b0, b1| {
        stats.hunks += 1;
        stats.removed += a1 - a0;
        stats.added += b1 - b0;
        hunks.push(Hunk {
            a_start: a0,
            a_end: a1,
            b_start: b0,
            b_end: b1,
        });
    });
    DiffResult { hunks, stats }
}

/// Plain Histogram over the whole input (reference implementation for tests/benchmarks).
#[cfg(test)]
fn diff_plain<T>(input: &InternedInput<T>) -> Vec<[u32; 4]> {
    let mut out = Vec::new();
    diff(
        Algorithm::Histogram,
        input,
        |before: Range<u32>, after: Range<u32>| {
            out.push([before.start, before.end, after.start, after.end])
        },
    );
    out
}

/// Histogram diff accelerated by anchoring.
///
/// Plain Histogram degrades to O(hunks x lines) when most lines are unique (logs, data
/// dumps). Lines that occur exactly once on each side are order-consistent anchors once
/// reduced to their longest increasing subsequence; the gaps between anchors are diffed
/// independently with Histogram (tokens renumbered compactly per gap so the per-call tables
/// stay small). The algorithm is still Histogram everywhere.
fn diff_segmented<T>(input: &InternedInput<T>, mut emit: impl FnMut(u32, u32, u32, u32)) {
    let nt = input.interner.num_tokens() as usize;
    let before = &input.before;
    let after = &input.after;

    let (mut count_a, mut count_b) = (vec![0u32; nt], vec![0u32; nt]);
    let mut pos_b = vec![u32::MAX; nt];
    for t in before {
        count_a[t.0 as usize] += 1;
    }
    for (j, t) in after.iter().enumerate() {
        count_b[t.0 as usize] += 1;
        pos_b[t.0 as usize] = j as u32;
    }
    // Candidates (index in a, index in b), increasing in the first coordinate.
    let cand: Vec<(u32, u32)> = before
        .iter()
        .enumerate()
        .filter(|(_, t)| count_a[t.0 as usize] == 1 && count_b[t.0 as usize] == 1)
        .map(|(i, t)| (i as u32, pos_b[t.0 as usize]))
        .collect();

    // Longest increasing subsequence on the second coordinate.
    let mut tails: Vec<usize> = Vec::new();
    let mut prev = vec![usize::MAX; cand.len()];
    for k in 0..cand.len() {
        let y = cand[k].1;
        let p = tails.partition_point(|&t| cand[t].1 < y);
        if p > 0 {
            prev[k] = tails[p - 1];
        }
        if p == tails.len() {
            tails.push(k);
        } else {
            tails[p] = k;
        }
    }
    let mut anchors = Vec::with_capacity(tails.len());
    let mut k = tails.last().copied().unwrap_or(usize::MAX);
    while k != usize::MAX {
        anchors.push(cand[k]);
        k = prev[k];
    }
    anchors.reverse();

    let mut map = vec![u32::MAX; nt];
    let mut used: Vec<u32> = Vec::new();
    let mut run = |a0: u32, a1: u32, b0: u32, b1: u32| {
        if a0 == a1 && b0 == b1 {
            return;
        }
        let mut next = 0u32;
        used.clear();
        let mut renumber = |t: &Token| -> Token {
            let m = &mut map[t.0 as usize];
            if *m == u32::MAX {
                *m = next;
                next += 1;
                used.push(t.0);
            }
            Token(*m)
        };
        let x: Vec<Token> = before[a0 as usize..a1 as usize]
            .iter()
            .map(&mut renumber)
            .collect();
        let y: Vec<Token> = after[b0 as usize..b1 as usize]
            .iter()
            .map(&mut renumber)
            .collect();
        diff_with_tokens(
            Algorithm::Histogram,
            &x,
            &y,
            next,
            |r1: Range<u32>, r2: Range<u32>| {
                emit(r1.start + a0, r1.end + a0, r2.start + b0, r2.end + b0)
            },
        );
        for &u in &used {
            map[u as usize] = u32::MAX;
        }
    };
    let (mut a0, mut b0) = (0u32, 0u32);
    for (i, j) in anchors {
        run(a0, i, b0, j);
        a0 = i + 1;
        b0 = j + 1;
    }
    run(a0, before.len() as u32, b0, after.len() as u32);
}

/// Convenience: flat hunk array only.
pub fn diff_lines_flat(a: &str, b: &str) -> Vec<u32> {
    diff_lines(a, b).to_flat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_has_no_hunks() {
        let r = diff_lines("a\nb\nc\n", "a\nb\nc\n");
        assert!(r.hunks.is_empty());
        assert_eq!(r.stats, DiffStats::default());
    }

    #[test]
    fn replace_insert_delete() {
        // line 1 replaced, line 3 deleted, new line appended
        let a = "one\ntwo\nthree\nfour\nfive\n";
        let b = "one\nTWO\nthree\nfive\nsix\n";
        let r = diff_lines(a, b);
        assert_eq!(
            r.hunks,
            vec![
                Hunk {
                    a_start: 1,
                    a_end: 2,
                    b_start: 1,
                    b_end: 2
                },
                Hunk {
                    a_start: 3,
                    a_end: 4,
                    b_start: 3,
                    b_end: 3
                },
                Hunk {
                    a_start: 5,
                    a_end: 5,
                    b_start: 4,
                    b_end: 5
                },
            ]
        );
        assert_eq!(
            r.stats,
            DiffStats {
                hunks: 3,
                removed: 2,
                added: 2
            }
        );
        assert_eq!(r.to_flat(), vec![1, 2, 1, 2, 3, 4, 3, 3, 5, 5, 4, 5]);
    }

    #[test]
    fn empty_sides() {
        assert_eq!(diff_lines("", "a\nb\n").to_flat(), vec![0, 0, 0, 2]);
        assert_eq!(diff_lines("a\nb\n", "").to_flat(), vec![0, 2, 0, 0]);
    }

    #[test]
    fn serializes_camel_case() {
        let r = diff_lines("a\n", "b\n");
        let v = serde_json::to_value(&r).unwrap();
        assert_eq!(v["hunks"][0]["aStart"], 0);
        assert_eq!(v["stats"]["hunks"], 1);
    }

    /// Source-like text: many repeated lines (braces, common statements) as in real code.
    fn source_like(n: usize) -> Vec<String> {
        let mut x: u32 = 42;
        (0..n)
            .map(|i| {
                x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                let indent = "    ".repeat((x >> 28) as usize % 4);
                match (x >> 16) % 6 {
                    0 => format!("{indent}const v_{} = compute({});", i % 40, (x >> 8) % 100),
                    1 => format!("{indent}if (items.length > {}) {{", (x >> 8) % 10),
                    2 => format!("{indent}}}"),
                    3 => format!("{indent}// handle {} state", (x >> 8) % 12),
                    4 => format!("{indent}return value + {};", (x >> 8) % 10),
                    _ => format!("{indent}buffer.push({});", (x >> 8) % 20),
                }
            })
            .collect()
    }

    /// 100k lines with ~0.2% edited lines (200 hunks). Fast in release; only a loose sanity bound in debug.
    #[test]
    fn perf_sanity_100k_lines() {
        let n = 100_000;
        let a = source_like(n);
        let mut b = a.clone();
        for i in (0..n).step_by(500) {
            b[i] = format!("    let changed_{i} = 0;");
        }
        let (a, b) = (a.join("\n"), b.join("\n"));
        let t = std::time::Instant::now();
        let r = diff_lines(&a, &b);
        let ms = t.elapsed().as_millis();
        assert!(r.hunks.len() > 100);
        let limit = if cfg!(debug_assertions) { 3000 } else { 150 };
        assert!(ms < limit, "100k line diff took {ms} ms (limit {limit})");
    }

    #[test]
    fn trailing_newline_is_a_line() {
        // "a\n" is 2 lines (CodeMirror convention), so a missing final newline is a change.
        assert_eq!(diff_lines("x\na", "x\na\n").to_flat(), vec![2, 2, 2, 3]);
        assert_eq!(diff_lines("x\na\n", "x\na").to_flat(), vec![2, 3, 2, 2]);
        assert!(diff_lines("x\na\n", "x\na\n").hunks.is_empty());
        assert!(diff_lines("", "").hunks.is_empty());
        // Line counts match the editor: hunks never exceed split('\n') counts.
        let r = diff_lines("a\n", "b\n\n");
        assert!(r.hunks.iter().all(|h| h.a_end <= 2 && h.b_end <= 3));
    }

    fn tokens_of(a: &[String], b: &[String]) -> InternedInput<String> {
        let mut input: InternedInput<String> = InternedInput::default();
        input.update_before(a.iter().cloned());
        input.update_after(b.iter().cloned());
        input
    }

    fn segmented(input: &InternedInput<String>) -> Vec<[u32; 4]> {
        let mut out = Vec::new();
        diff_segmented(input, |a0, a1, b0, b1| out.push([a0, a1, b0, b1]));
        out
    }

    /// Applying the hunks to `a` must reproduce `b`.
    fn assert_valid(a: &[String], b: &[String], hunks: &[[u32; 4]]) {
        let (mut ia, mut ib) = (0usize, 0usize);
        for h in hunks {
            let (a0, a1, b0, b1) = (h[0] as usize, h[1] as usize, h[2] as usize, h[3] as usize);
            assert_eq!(a[ia..a0], b[ib..b0], "unchanged gap must be equal");
            ia = a1;
            ib = b1;
        }
        assert_eq!(a[ia..], b[ib..]);
    }

    #[test]
    fn segmented_agrees_with_plain_histogram() {
        let mut x: u32 = 7;
        let mut rnd = move |m: u32| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 8) % m
        };
        for case in 0..300 {
            let n = 1 + rnd(200) as usize;
            // Mix of unique lines and a small pool of repeated ones.
            let a: Vec<String> = (0..n)
                .map(|i| {
                    if rnd(4) == 0 {
                        format!("rep {}", rnd(5))
                    } else {
                        format!("uniq {case} {i}")
                    }
                })
                .collect();
            let mut b = a.clone();
            for _ in 0..rnd(12) {
                let p = rnd(b.len() as u32 + 1) as usize;
                match rnd(3) {
                    0 if p < b.len() => {
                        b.remove(p);
                    }
                    1 => b.insert(p, format!("new {}", rnd(1000))),
                    _ if p < b.len() => b[p] = format!("chg {}", rnd(1000)),
                    _ => {}
                }
            }
            let input = tokens_of(&a, &b);
            let seg = segmented(&input);
            assert_valid(&a, &b, &seg);
            let plain = diff_plain(&input);
            assert_valid(&a, &b, &plain);
            // Equivalent alignments of repeated lines may slide; sizes must agree.
            let size = |h: &[[u32; 4]]| -> (u32, u32) {
                h.iter()
                    .fold((0, 0), |(r, s), x| (r + x[1] - x[0], s + x[3] - x[2]))
            };
            assert_eq!(size(&seg), size(&plain), "case {case}");
            if a.iter().all(|l| l.starts_with("uniq")) {
                assert_eq!(seg, plain, "unique lines: case {case}");
            }
        }
    }

    #[test]
    fn segmented_handles_moves_and_duplicates() {
        // Reordered unique lines: anchors reduce to an LIS, result must still be valid.
        let a: Vec<String> = (0..50).map(|i| format!("l{i}")).collect();
        let mut b = a.clone();
        b.swap(3, 40);
        b.rotate_left(7);
        let input = tokens_of(&a, &b);
        assert_valid(&a, &b, &segmented(&input));
    }

    /// Release only: many hunks on unique lines (plain Histogram: 237 ms / 2.4 s before anchoring).
    /// Run with `--release -- --ignored --nocapture` to see the numbers.
    #[test]
    #[ignore]
    fn perf_unique_lines_many_hunks() {
        let n = 100_000;
        let a: Vec<String> = (0..n).map(|i| format!("row {i} value {}", i * 7)).collect();
        for step in [50usize, 50 * 5, 5] {
            let mut b = a.clone();
            for i in (0..n).step_by(step) {
                b[i] = format!("changed {i}");
            }
            let (ja, jb) = (a.join("\n"), b.join("\n"));
            let t = std::time::Instant::now();
            let r = diff_lines(&ja, &jb);
            println!("step {step}: {} hunks in {:?}", r.hunks.len(), t.elapsed());
            if step >= 50 {
                let input = tokens_of(&a, &b);
                let t = std::time::Instant::now();
                let plain = diff_plain(&input);
                println!("  plain histogram: {:?}", t.elapsed());
                assert_eq!(r.to_flat(), plain.concat(), "identical to plain Histogram");
            }
        }
    }
}
