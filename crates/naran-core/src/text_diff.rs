//! Line level diff using `imara-diff` (Histogram). Always used, regardless of file size.
//! Lines are split at `\n` only (CodeMirror convention: `"a\n"` is 2 lines).
//! Word level highlighting is done in the UI, only inside changed hunks.

use std::borrow::Cow;

use imara_diff::{Algorithm, Diff, InternedInput, Token};
use serde::{Deserialize, Serialize};

/// Comparison options. They only change which lines are *considered equal*; the texts that
/// are displayed and saved are never touched.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DiffOptions {
    /// Lines that differ only in whitespace (any amount, anywhere, including `\r`) are equal.
    pub ignore_whitespace: bool,
    /// Lines that differ only in letter case are equal (Unicode lowercase mapping).
    pub ignore_case: bool,
    /// Blank lines (empty or whitespace only) are excluded from matching, so a region that
    /// differs only in blank lines is not reported.
    pub ignore_blank_lines: bool,
}

impl DiffOptions {
    pub fn is_default(&self) -> bool {
        !(self.ignore_whitespace || self.ignore_case || self.ignore_blank_lines)
    }
}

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
    diff_lines_with(a, b, &DiffOptions::default())
}

/// Like [`diff_lines`], honoring [`DiffOptions`].
///
/// Lines are compared through normalized keys (whitespace removed, lowercased) while the hunks
/// keep addressing the original lines. With `ignore_blank_lines`, blank lines are left out of
/// the diff input entirely and every hunk is mapped back to original line numbers:
///
/// - a non-empty side of a hunk spans from its first to its last kept (non-blank) line, so
///   blank lines inside the span belong to the hunk, but blank lines around it do not;
/// - an empty side (pure insertion or deletion) sits right after the previous kept line.
///
/// Hunks stay ordered, non-overlapping and within the line counts of the original texts.
pub fn diff_lines_with(a: &str, b: &str, options: &DiffOptions) -> DiffResult {
    if options.is_default() {
        let mut input: InternedInput<&str> = InternedInput::default();
        input.update_before(a.split('\n'));
        input.update_after(b.split('\n'));
        return collect(&input, None, None);
    }
    let (keys_a, kept_a) = line_keys(a, options);
    let (keys_b, kept_b) = line_keys(b, options);
    let mut input: InternedInput<Cow<str>> = InternedInput::default();
    input.update_before(keys_a.into_iter());
    input.update_after(keys_b.into_iter());
    if options.ignore_blank_lines {
        collect(&input, Some(&kept_a), Some(&kept_b))
    } else {
        collect(&input, None, None)
    }
}

/// Comparison key of one line: whitespace removed and/or lowercased, as the options say.
fn line_key<'a>(line: &'a str, options: &DiffOptions) -> Cow<'a, str> {
    let mut key = Cow::Borrowed(line);
    if options.ignore_whitespace && line.chars().any(char::is_whitespace) {
        key = Cow::Owned(line.chars().filter(|c| !c.is_whitespace()).collect());
    }
    // Allocate only if some character actually changes under lowercasing.
    if options.ignore_case && key.chars().any(|c| c.to_lowercase().ne(std::iter::once(c))) {
        key = Cow::Owned(key.to_lowercase());
    }
    key
}

fn is_blank(line: &str) -> bool {
    line.chars().all(char::is_whitespace)
}

/// Normalized keys of the lines of `text`, plus the original index of every kept line
/// (only filled when blank lines are dropped).
fn line_keys<'a>(text: &'a str, options: &DiffOptions) -> (Vec<Cow<'a, str>>, Vec<u32>) {
    let mut keys = Vec::new();
    let mut kept = Vec::new();
    for (i, line) in text.split('\n').enumerate() {
        if options.ignore_blank_lines {
            if is_blank(line) {
                continue;
            }
            kept.push(i as u32);
        }
        keys.push(line_key(line, options));
    }
    (keys, kept)
}

/// Runs the segmented Histogram and turns the hunks into a [`DiffResult`]. `kept_*` map diff
/// input indexes back to original line indexes (`None`: identity).
fn collect<T>(
    input: &InternedInput<T>,
    kept_a: Option<&[u32]>,
    kept_b: Option<&[u32]>,
) -> DiffResult {
    // Start (non-empty side) or insertion point (empty side) and end of a compact range.
    fn map_range(kept: Option<&[u32]>, from: u32, to: u32) -> (u32, u32) {
        match kept {
            None => (from, to),
            Some(kept) => {
                let end = if to > 0 { kept[to as usize - 1] + 1 } else { 0 };
                let start = if from < to { kept[from as usize] } else { end };
                (start, end)
            }
        }
    }
    let mut hunks = Vec::new();
    let mut stats = DiffStats::default();
    diff_segmented(input, |a0, a1, b0, b1| {
        let (a_start, a_end) = map_range(kept_a, a0, a1);
        let (b_start, b_end) = map_range(kept_b, b0, b1);
        stats.hunks += 1;
        stats.removed += a_end - a_start;
        stats.added += b_end - b_start;
        hunks.push(Hunk {
            a_start,
            a_end,
            b_start,
            b_end,
        });
    });
    DiffResult { hunks, stats }
}

/// Plain Histogram over the whole input (reference implementation for tests/benchmarks).
#[cfg(test)]
fn diff_plain<T>(input: &InternedInput<T>) -> Vec<[u32; 4]> {
    Diff::compute(Algorithm::Histogram, input)
        .hunks()
        .map(|h| [h.before.start, h.before.end, h.after.start, h.after.end])
        .collect()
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
    let mut diff = Diff::default();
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
        diff.compute_with(Algorithm::Histogram, &x, &y, next);
        for h in diff.hunks() {
            emit(
                h.before.start + a0,
                h.before.end + a0,
                h.after.start + b0,
                h.after.end + b0,
            );
        }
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

/// Convenience: flat hunk array only, with options.
pub fn diff_lines_flat_with(a: &str, b: &str, options: &DiffOptions) -> Vec<u32> {
    diff_lines_with(a, b, options).to_flat()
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

    fn opts(whitespace: bool, case: bool, blank: bool) -> DiffOptions {
        DiffOptions {
            ignore_whitespace: whitespace,
            ignore_case: case,
            ignore_blank_lines: blank,
        }
    }

    fn flat(a: &str, b: &str, o: &DiffOptions) -> Vec<u32> {
        diff_lines_with(a, b, o).to_flat()
    }

    #[test]
    fn default_options_match_plain_diff() {
        let (a, b) = ("one\ntwo\nthree\n", "one\nTWO\n\nthree\n");
        assert_eq!(
            diff_lines_with(a, b, &DiffOptions::default()),
            diff_lines(a, b)
        );
        assert!(DiffOptions::default().is_default());
        assert!(!opts(false, true, false).is_default());
    }

    #[test]
    fn ignore_whitespace_only() {
        let o = opts(true, false, false);
        assert!(flat("a  b\n\tc\n", "ab\nc  \n", &o).is_empty());
        // Whitespace-only line equals an empty line.
        assert!(flat("x\n   \ny", "x\n\ny", &o).is_empty());
        // Real changes are still found, case still matters.
        assert_eq!(flat("a b\nc\n", "a b\nC\n", &o), vec![1, 2, 1, 2]);
        // Without the option the same texts differ.
        assert!(!flat("a  b\n", "ab\n", &DiffOptions::default()).is_empty());
        // Unicode whitespace (NBSP, ideographic space).
        assert!(flat("a\u{a0}b\u{3000}c", "abc", &o).is_empty());
    }

    #[test]
    fn ignore_case_only() {
        let o = opts(false, true, false);
        assert!(flat("Hello\nWORLD", "hello\nworld", &o).is_empty());
        assert!(flat("\u{c4}\u{d6}", "\u{e4}\u{f6}", &o).is_empty());
        // Whitespace still matters.
        assert_eq!(flat("a b\n", "ab\n", &o), vec![0, 1, 0, 1]);
        assert_eq!(flat("abc\nx\n", "ABD\nX\n", &o), vec![0, 1, 0, 1]);
    }

    #[test]
    fn whitespace_and_case_combined() {
        let o = opts(true, true, false);
        assert!(flat("Foo  Bar\n", "fooBAR\n", &o).is_empty());
        assert_eq!(flat("Foo\nBar\n", "foo\nBaz\n", &o), vec![1, 2, 1, 2]);
    }

    #[test]
    fn blank_lines_in_the_middle_are_ignored() {
        let o = opts(false, false, true);
        assert!(flat("a\n\nb", "a\nb", &o).is_empty());
        assert!(flat("a\nb", "a\n\n\nb", &o).is_empty());
        // Whitespace-only lines are blank too.
        assert!(flat("a\n  \t\nb", "a\nb", &o).is_empty());
        // Without the option they are changes.
        assert!(!flat("a\n\nb", "a\nb", &DiffOptions::default()).is_empty());
    }

    #[test]
    fn blank_lines_at_start_and_end_are_ignored() {
        let o = opts(false, false, true);
        assert!(flat("\n\na\nb\n\n", "a\nb", &o).is_empty());
        assert!(flat("a\nb", "a\nb\n", &o).is_empty()); // trailing newline
        assert!(flat("a\nb\n\n\n", "a\nb\n", &o).is_empty());
        assert!(flat("\n\n", "", &o).is_empty());
        assert!(flat("", "\n   \n", &o).is_empty());
    }

    #[test]
    fn blank_only_differences_do_not_hide_real_ones() {
        let o = opts(false, false, true);
        // Replace: blank lines around the changed line are not part of the hunk.
        assert_eq!(flat("a\n\nX\n\nb", "a\nY\nb", &o), vec![2, 3, 1, 2]);
        // Insertion goes right after the previous non-blank line.
        assert_eq!(flat("a\n\nb", "a\nNEW\nb", &o), vec![1, 1, 1, 2]);
        // Deletion.
        assert_eq!(flat("a\nNEW\n\nb", "a\nb", &o), vec![1, 2, 1, 1]);
        // Blank lines inside a changed span belong to the hunk.
        let r = diff_lines_with("a\nX\n\nY\nb", "a\nZ\nb", &o);
        assert_eq!(r.to_flat(), vec![1, 4, 1, 2]);
        assert_eq!(
            r.stats,
            DiffStats {
                hunks: 1,
                removed: 3,
                added: 1
            }
        );
        // Everything on one side added to an empty text.
        assert_eq!(flat("", "\n x\n\ny\n", &o), vec![0, 0, 1, 4]);
        assert_eq!(flat("\n\n", "x", &o), vec![0, 0, 0, 1]);
    }

    #[test]
    fn crlf_text() {
        // Texts are normally LF only; a stray `\r` is whitespace (and makes a line "blank").
        let crlf = "a\r\nb\r\n";
        let lf = "a\nb\n";
        assert!(!flat(crlf, lf, &DiffOptions::default()).is_empty());
        assert!(flat(crlf, lf, &opts(true, false, false)).is_empty());
        assert!(flat("x\r\n\r\ny\r\n", "x\r\ny\r\n", &opts(false, false, true)).is_empty());
        assert!(flat("x\r\n\r\ny\r\n", "X\ny\n", &opts(true, true, true)).is_empty());
        // A real change is still found with CRLF and every option on.
        assert_eq!(
            flat("x\r\n\r\ny\r\n", "x\n\nz\n", &opts(true, true, true)),
            vec![2, 3, 2, 3]
        );
    }

    #[test]
    fn all_options_together() {
        let o = opts(true, true, true);
        let a = "  Alpha  \n\nBeta\n\n\nGamma\n";
        let b = "alpha\nBETA\n\ngamma changed\n";
        // Only the last line really differs.
        assert_eq!(flat(a, b, &o), vec![5, 6, 3, 4]);
    }

    /// Hunks must be ordered, inside the texts, and everything between them must be equal under
    /// the options.
    fn assert_hunks_consistent(a: &str, b: &str, o: &DiffOptions) {
        let la: Vec<&str> = a.split('\n').collect();
        let lb: Vec<&str> = b.split('\n').collect();
        let norm = |lines: &[&str]| -> Vec<String> {
            lines
                .iter()
                .filter(|l| !(o.ignore_blank_lines && is_blank(l)))
                .map(|l| line_key(l, o).into_owned())
                .collect()
        };
        let (mut ia, mut ib) = (0usize, 0usize);
        for h in diff_lines_with(a, b, o).hunks {
            let (a0, a1, b0, b1) = (
                h.a_start as usize,
                h.a_end as usize,
                h.b_start as usize,
                h.b_end as usize,
            );
            assert!(ia <= a0 && a0 <= a1 && a1 <= la.len(), "{a:?} {b:?} {o:?}");
            assert!(ib <= b0 && b0 <= b1 && b1 <= lb.len(), "{a:?} {b:?} {o:?}");
            assert_eq!(norm(&la[ia..a0]), norm(&lb[ib..b0]), "{a:?} {b:?} {o:?}");
            ia = a1;
            ib = b1;
        }
        assert_eq!(norm(&la[ia..]), norm(&lb[ib..]), "{a:?} {b:?} {o:?}");
    }

    #[test]
    fn options_keep_hunks_consistent_on_random_texts() {
        let pool = [
            "alpha", "Alpha", "al pha", "beta", "BETA", "", "  ", "\t", "gamma", "x\r", "\r",
        ];
        let mut x: u32 = 99;
        let mut rnd = move |m: u32| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 8) % m
        };
        for case in 0..400 {
            let make = |rnd: &mut dyn FnMut(u32) -> u32| -> String {
                let n = rnd(14) as usize;
                (0..n)
                    .map(|_| pool[rnd(pool.len() as u32) as usize])
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            let a = make(&mut rnd);
            let b = make(&mut rnd);
            let o = opts(case % 2 == 1, (case / 2) % 2 == 1, (case / 4) % 2 == 1);
            assert_hunks_consistent(&a, &b, &o);
        }
    }

    #[test]
    fn options_serialize_camel_case_and_default_missing_fields() {
        let o: DiffOptions = serde_json::from_str(r#"{"ignoreCase":true}"#).unwrap();
        assert_eq!(o, opts(false, true, false));
        let v = serde_json::to_value(opts(true, false, true)).unwrap();
        assert_eq!(v["ignoreWhitespace"], true);
        assert_eq!(v["ignoreBlankLines"], true);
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
