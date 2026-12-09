//! Command line parsing: `naran compare <left> <right>` and the bare `naran <left> <right>`.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RequestKind {
    /// Both paths are files.
    File,
    /// Both paths are folders.
    Folder,
    /// One path is a file and the other a folder.
    Mismatch,
    /// At least one path does not exist.
    Missing,
    /// Only one path was given; the UI pre-fills the start tab.
    Single,
}

/// A request to open a comparison, sent to the UI (initial launch or forwarded second launch).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub kind: RequestKind,
    pub left: String,
    pub right: String,
}

/// Makes `raw` absolute against `cwd` without the `\\?\` prefix that `canonicalize` adds.
fn absolutize(raw: &OsStr, cwd: &Path) -> PathBuf {
    let p = Path::new(raw);
    let joined = if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    };
    std::path::absolute(&joined).unwrap_or(joined)
}

fn is_blank(s: &OsStr) -> bool {
    s.to_string_lossy().trim().is_empty()
}

pub fn classify(left: impl AsRef<OsStr>, right: impl AsRef<OsStr>, cwd: &Path) -> OpenRequest {
    let (left, right) = (left.as_ref(), right.as_ref());
    let (left_blank, right_blank) = (is_blank(left), is_blank(right));
    let l = absolutize(left, cwd);
    let r = absolutize(right, cwd);
    let kind = if left_blank || right_blank {
        RequestKind::Single
    } else if !l.exists() || !r.exists() {
        RequestKind::Missing
    } else {
        match (l.is_dir(), r.is_dir()) {
            (true, true) => RequestKind::Folder,
            (false, false) => RequestKind::File,
            _ => RequestKind::Mismatch,
        }
    };
    OpenRequest {
        kind,
        left: if left_blank {
            String::new()
        } else {
            l.to_string_lossy().into_owned()
        },
        right: if right_blank {
            String::new()
        } else {
            r.to_string_lossy().into_owned()
        },
    }
}

/// Undoes the `CommandLineToArgvW` artifact of a quoted path ending in a backslash.
///
/// `naran "C:\a b\" "D:\c"` is parsed as ONE argument `C:\a b" D:\c` because `\"` is an escaped
/// quote. Windows paths cannot contain `"`, so every quote inside an argument is such an
/// artifact: the text is split at the quotes, and a piece that was followed by a quote regains
/// the backslash that was swallowed (`C:\a b` -> `C:\a b\`, harmless for folders).
///
/// Only applied on Windows: on other systems `"` is a legal file name character and arguments
/// arrive exactly as the user wrote them.
fn split_quote_artifacts(arg: &OsStr) -> Vec<OsString> {
    if !cfg!(windows) {
        return vec![arg.to_os_string()];
    }
    let Some(text) = arg.to_str().filter(|t| t.contains('"')) else {
        return vec![arg.to_os_string()];
    };
    let pieces: Vec<&str> = text.split('"').collect();
    let last = pieces.len() - 1;
    pieces
        .iter()
        .enumerate()
        .filter_map(|(i, piece)| {
            let piece = piece.trim();
            if piece.is_empty() {
                return None;
            }
            let mut s = piece.to_string();
            if i < last && !s.ends_with(['\\', '/']) {
                s.push('\\');
            }
            Some(OsString::from(s))
        })
        .collect()
}

/// Parses process arguments (including argv[0]). Returns at most one request.
pub fn parse_args<S: AsRef<OsStr>>(args: &[S], cwd: &Path) -> Vec<OpenRequest> {
    let mut paths: Vec<OsString> = Vec::new();
    for (i, a) in args.iter().enumerate().skip(1) {
        let a = a.as_ref();
        if a.to_string_lossy().starts_with("--") {
            continue; // reserved for future flags such as --wait
        }
        if i == 1 && a.eq_ignore_ascii_case("compare") {
            continue;
        }
        paths.extend(split_quote_artifacts(a));
    }
    match paths.as_slice() {
        [] => Vec::new(),
        [only] => vec![classify(only, "", cwd)],
        [l, r, ..] => vec![classify(l, r, cwd)],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[cfg(windows)]
    fn pieces(arg: &str) -> Vec<String> {
        split_quote_artifacts(OsStr::new(arg))
            .into_iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn compare_subcommand_and_bare_form() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, "x").unwrap();
        std::fs::write(&b, "y").unwrap();
        let (a, b) = (a.to_str().unwrap(), b.to_str().unwrap());
        let r1 = parse_args(&args(&["naran", "compare", a, b]), dir.path());
        let r2 = parse_args(&args(&["naran", a, b]), dir.path());
        assert_eq!(r1, r2);
        assert_eq!(r1[0].kind, RequestKind::File);
    }

    #[test]
    fn detects_folders_mismatch_and_missing() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        let f = dir.path().join("f.txt");
        std::fs::write(&f, "x").unwrap();
        let cwd = dir.path();
        assert_eq!(classify("sub", "sub", cwd).kind, RequestKind::Folder);
        assert_eq!(classify("sub", "f.txt", cwd).kind, RequestKind::Mismatch);
        assert_eq!(classify("sub", "nope", cwd).kind, RequestKind::Missing);
        assert_eq!(classify("f.txt", "", cwd).kind, RequestKind::Single);
    }

    #[test]
    fn no_paths_yields_nothing() {
        assert!(parse_args(&args(&["naran"]), Path::new(".")).is_empty());
        assert!(parse_args(&args(&["naran", "--wait"]), Path::new(".")).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn strips_stray_quote_from_trailing_backslash() {
        let dir = tempfile::tempdir().unwrap();
        let raw = format!("{}\"", dir.path().display());
        let req = parse_args(&["naran".to_string(), raw.clone(), raw], dir.path());
        assert_eq!(req[0].kind, RequestKind::Folder);
    }

    #[cfg(windows)]
    #[test]
    fn plain_arguments_are_untouched() {
        assert_eq!(pieces(r"C:\a b\c.txt"), vec![r"C:\a b\c.txt"]);
    }

    #[cfg(windows)]
    #[test]
    fn splits_two_paths_merged_by_trailing_backslash_quote() {
        // `naran "C:\a b\" "D:\c"` reaches the process as a single argument.
        assert_eq!(pieces("C:\\a b\\\" D:\\c"), vec![r"C:\a b\", r"D:\c"]);
        // Both paths end in a backslash.
        assert_eq!(pieces("C:\\a\\\" D:\\c\\\""), vec![r"C:\a\", r"D:\c\"]);
        // Single trailing quote.
        assert_eq!(pieces("C:\\dir\\\""), vec![r"C:\dir\"]);
    }

    #[cfg(windows)]
    #[test]
    fn merged_argument_becomes_one_folder_request() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a b");
        let c = dir.path().join("c");
        std::fs::create_dir(&a).unwrap();
        std::fs::create_dir(&c).unwrap();
        let merged = format!("{}\\\" {}", a.display(), c.display());
        let reqs = parse_args(&["naran".to_string(), merged], dir.path());
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].kind, RequestKind::Folder);
        assert!(reqs[0].left.trim_end_matches('\\').ends_with("a b"));
        assert!(reqs[0].right.ends_with('c'));
    }

    #[cfg(windows)]
    #[test]
    fn non_unicode_arguments_do_not_panic() {
        use std::os::windows::ffi::OsStringExt;
        let bad = OsString::from_wide(&[0x61, 0xD800, 0x62]);
        let reqs = parse_args(&[OsString::from("naran"), bad], Path::new("."));
        assert_eq!(reqs.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn quotes_are_kept_on_unix() {
        assert_eq!(
            split_quote_artifacts(OsStr::new("a\"b c")),
            vec![OsString::from("a\"b c")]
        );
    }

    #[cfg(unix)]
    #[test]
    fn non_unicode_arguments_do_not_panic_on_unix() {
        use std::os::unix::ffi::OsStringExt;
        let bad = OsString::from_vec(vec![0x61, 0xFF, 0x62]);
        let reqs = parse_args(&[OsString::from("naran"), bad], Path::new("."));
        assert_eq!(reqs.len(), 1);
    }
}
