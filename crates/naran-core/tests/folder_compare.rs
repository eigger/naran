use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use naran_core::folder::*;

fn write(root: &Path, rel: &str, data: &[u8]) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, data).unwrap();
}

fn set_mtime(root: &Path, rel: &str, t: SystemTime) {
    let f = fs::OpenOptions::new()
        .write(true)
        .open(root.join(rel))
        .unwrap();
    f.set_modified(t).unwrap();
}

fn status_of(entries: &[FolderEntry], path: &str) -> EntryStatus {
    entries
        .iter()
        .find(|e| e.path == path)
        .unwrap_or_else(|| panic!("missing {path}"))
        .status
}

fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let (l, r) = (t.path().join("left"), t.path().join("right"));
    fs::create_dir_all(&l).unwrap();
    fs::create_dir_all(&r).unwrap();
    (t, l, r)
}

#[test]
fn classifies_entries() {
    let (_t, l, r) = setup();
    let old = SystemTime::now() - Duration::from_secs(3600);
    let older = old - Duration::from_secs(3600);

    write(&l, "same.txt", b"abc");
    write(&r, "same.txt", b"abc");
    // Same size, different mtime, same content -> needs content verdict -> Same.
    write(&l, "touched.txt", b"hello");
    write(&r, "touched.txt", b"hello");
    set_mtime(&l, "touched.txt", old);
    set_mtime(&r, "touched.txt", older);
    // Same size, different mtime, different content.
    write(&l, "edited.txt", b"hello");
    write(&r, "edited.txt", b"hellO");
    set_mtime(&l, "edited.txt", old);
    set_mtime(&r, "edited.txt", older);
    // Different size.
    write(&l, "sized.txt", b"1");
    write(&r, "sized.txt", b"12");
    write(&l, "only-left.txt", b"x");
    write(&r, "only-right.txt", b"x");
    // File vs folder.
    write(&l, "mismatch", b"x");
    write(&r, "mismatch/inner.txt", b"x");
    // Nested folders.
    write(&l, "dir_same/a.txt", b"a");
    write(&r, "dir_same/a.txt", b"a");
    set_mtime(&l, "dir_same/a.txt", old);
    set_mtime(&r, "dir_same/a.txt", old);
    write(&l, "dir_diff/deep/b.txt", b"left");
    write(&r, "dir_diff/deep/b.txt", b"rite");
    set_mtime(&l, "dir_diff/deep/b.txt", old);
    set_mtime(&r, "dir_diff/deep/b.txt", older);
    write(&l, "left_dir/x/y.txt", b"y");

    let (e, s) =
        compare_folders_collect(&l, &r, &FolderOptions::default(), &CancelToken::new()).unwrap();
    use EntryStatus::*;
    assert_eq!(status_of(&e, "same.txt"), Same);
    assert_eq!(status_of(&e, "touched.txt"), Same);
    assert_eq!(status_of(&e, "edited.txt"), Different);
    assert_eq!(status_of(&e, "sized.txt"), Different);
    assert_eq!(status_of(&e, "only-left.txt"), LeftOnly);
    assert_eq!(status_of(&e, "only-right.txt"), RightOnly);
    assert_eq!(status_of(&e, "mismatch"), TypeMismatch);
    assert_eq!(status_of(&e, "mismatch/inner.txt"), RightOnly);
    assert_eq!(status_of(&e, "dir_same"), Same);
    assert_eq!(status_of(&e, "dir_diff"), Different);
    assert_eq!(status_of(&e, "dir_diff/deep"), Different);
    assert_eq!(status_of(&e, "dir_diff/deep/b.txt"), Different);
    assert_eq!(status_of(&e, "left_dir"), LeftOnly);
    assert_eq!(status_of(&e, "left_dir/x/y.txt"), LeftOnly);
    assert!(e.iter().all(|x| x.status != Pending));
    assert_eq!(s.total as usize, e.len());
    assert!(!s.cancelled);

    // Parents always precede their children.
    let pos = |p: &str| e.iter().position(|x| x.path == p).unwrap();
    assert!(pos("dir_diff") < pos("dir_diff/deep"));
    assert!(pos("dir_diff/deep") < pos("dir_diff/deep/b.txt"));
}

#[test]
fn without_content_compare_mtime_decides() {
    let (_t, l, r) = setup();
    let old = SystemTime::now() - Duration::from_secs(3600);
    write(&l, "f.txt", b"same");
    write(&r, "f.txt", b"same");
    set_mtime(&l, "f.txt", old);
    set_mtime(&r, "f.txt", old - Duration::from_secs(100));
    let opts = FolderOptions {
        compare_contents: false,
        ..Default::default()
    };
    let (e, _) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(status_of(&e, "f.txt"), EntryStatus::Different);
}

#[test]
fn case_insensitive_pairing_and_excludes() {
    let (_t, l, r) = setup();
    write(&l, "Readme.TXT", b"a");
    write(&r, "readme.txt", b"a");
    write(&l, ".git/config", b"x");
    let opts = FolderOptions {
        case_insensitive: true,
        exclude_names: vec![".GIT".into()],
        ..Default::default()
    };
    let (e, s) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(e.len(), 1);
    assert_eq!(e[0].path, "Readme.TXT");
    assert_eq!(e[0].right_path.as_deref(), Some("readme.txt"));
    assert_eq!(e[0].status, EntryStatus::Same);
    assert_eq!(s.same, 1);

    let opts = FolderOptions {
        case_insensitive: false,
        exclude_names: vec![".git".into()],
        ..opts
    };
    let (e, _) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(e.len(), 2);
    assert!(e.iter().all(|entry| entry.right_path.is_none()));
}

#[test]
fn file_presets_filter_verdicts_and_keep_matching_ancestors() {
    let (_t, l, r) = setup();
    for root in [&l, &r] {
        write(root, "src/APP.CPP", b"same");
        write(root, "CMakeLists.txt", b"same");
    }
    write(&l, "src/App.RC", b"old");
    write(&r, "src/App.RC", b"new");
    write(&l, "docs/readme.txt", b"x");
    write(&r, "docs/readme.txt", b"y");
    write(&r, "app.csproj", b"x");
    write(&l, "conflict", b"x");
    write(&r, "conflict/inner.hpp", b"x");
    write(&l, ".git/hidden.cpp", b"x");
    let mut opts = FolderOptions {
        file_filter: FileFilter::Cpp,
        exclude_names: vec![".git".into()],
        ..Default::default()
    };
    let (e, s) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(s.total, 5);
    assert_eq!(status_of(&e, "src"), EntryStatus::Same);
    assert_eq!(status_of(&e, "src/APP.CPP"), EntryStatus::Same);
    assert_eq!(status_of(&e, "CMakeLists.txt"), EntryStatus::Same);
    assert_eq!(status_of(&e, "conflict"), EntryStatus::TypeMismatch);
    assert_eq!(status_of(&e, "conflict/inner.hpp"), EntryStatus::RightOnly);

    opts.file_filter = FileFilter::Mfc;
    let (e, s) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(s.total, 6);
    assert_eq!(status_of(&e, "src/App.RC"), EntryStatus::Different);
    assert_eq!(status_of(&e, "src"), EntryStatus::Different);

    opts.file_filter = FileFilter::Csharp;
    let (e, s) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(s.total, 1);
    assert_eq!(status_of(&e, "app.csproj"), EntryStatus::RightOnly);
}

#[test]
fn custom_patterns_filter_files_keep_ancestors_and_exclusions() {
    let (_t, l, r) = setup();
    for root in [&l, &r] {
        write(root, "src/APP.CS", b"same");
        write(root, "src/test1.xaml", b"same");
        write(root, "src/testİ.xaml", b"same");
        write(root, "CMakeLists.txt", b"same");
        write(root, "src/test12.xaml", b"ignored");
        write(root, "src/app.cs.bak", b"ignored");
        write(root, ".git/hidden.cs", b"ignored");
    }
    write(&l, "src/extra.cs", b"left");
    let mut opts = FolderOptions {
        file_filter: FileFilter::Web,
        file_patterns: Some(" *.cs ; test?.xaml ; CMakeLists.txt ;; ".into()),
        case_insensitive: true,
        exclude_names: vec![".git".into()],
        ..Default::default()
    };
    let (entries, summary) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(summary.total, 6);
    assert_eq!(summary.left_only, 1);
    assert_eq!(status_of(&entries, "src/APP.CS"), EntryStatus::Same);
    assert_eq!(status_of(&entries, "src/extra.cs"), EntryStatus::LeftOnly);
    assert_eq!(status_of(&entries, "src/test1.xaml"), EntryStatus::Same);
    assert_eq!(status_of(&entries, "src/testİ.xaml"), EntryStatus::Same);
    assert_eq!(status_of(&entries, "CMakeLists.txt"), EntryStatus::Same);
    assert!(!entries
        .iter()
        .any(|e| e.path.contains("test12") || e.path.contains(".bak") || e.path.contains(".git")));
    opts.case_insensitive = false;
    let (entries, _) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert!(!entries.iter().any(|e| e.path.ends_with("APP.CS")));
    opts.file_patterns = Some(" ; ; ".into());
    let (_, all) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(all.total, 8);
}

#[test]
fn streams_batches_progress_and_done_last() {
    let (_t, l, r) = setup();
    for i in 0..50 {
        write(&l, &format!("d/f{i}.txt"), b"1");
        write(&r, &format!("d/f{i}.txt"), b"2");
    }
    let opts = FolderOptions {
        batch_size: 10,
        ..Default::default()
    };
    let mut events = Vec::new();
    compare_folders(&l, &r, &opts, &CancelToken::new(), &mut |ev| {
        events.push(ev)
    })
    .unwrap();
    let batches: Vec<usize> = events
        .iter()
        .filter_map(|e| match e {
            FolderEvent::Entries { entries } => Some(entries.len()),
            _ => None,
        })
        .collect();
    assert_eq!(batches, vec![10, 10, 10, 10, 10, 1]);
    assert!(matches!(events.last(), Some(FolderEvent::Done { .. })));
    assert!(events.iter().any(|e| matches!(e, FolderEvent::Progress(_))));
    // Wire format is camelCase and tagged.
    let json = serde_json::to_value(&events[events.len() - 1]).unwrap();
    assert_eq!(json["type"], "done");
    assert_eq!(json["summary"]["leftOnly"], 0);
}

#[test]
fn content_phase_emits_updates() {
    let (_t, l, r) = setup();
    let old = SystemTime::now() - Duration::from_secs(3600);
    write(&l, "a.txt", b"xx");
    write(&r, "a.txt", b"xx");
    set_mtime(&l, "a.txt", old);
    set_mtime(&r, "a.txt", old - Duration::from_secs(60));
    let mut saw_pending = false;
    let mut updates = 0;
    compare_folders(
        &l,
        &r,
        &FolderOptions::default(),
        &CancelToken::new(),
        &mut |ev| match ev {
            FolderEvent::Entries { entries } => {
                saw_pending |= entries.iter().any(|e| e.status == EntryStatus::Pending)
            }
            FolderEvent::Updates { updates: u } => updates += u.len(),
            _ => {}
        },
    )
    .unwrap();
    assert!(saw_pending);
    assert_eq!(updates, 1);
}

#[test]
fn cancellation_stops_and_reports() {
    let (_t, l, r) = setup();
    write(&l, "a.txt", b"1");
    write(&r, "a.txt", b"1");
    let token = CancelToken::new();
    token.cancel();
    let mut last = None;
    let s = compare_folders(&l, &r, &FolderOptions::default(), &token, &mut |ev| {
        last = Some(ev)
    })
    .unwrap();
    assert!(s.cancelled);
    assert!(matches!(last, Some(FolderEvent::Done { .. })));

    // Cancel mid-run from the callback.
    for i in 0..200 {
        write(&l, &format!("f{i}.txt"), b"1");
        write(&r, &format!("f{i}.txt"), b"1");
    }
    let old = SystemTime::now() - Duration::from_secs(3600);
    for i in 0..200 {
        set_mtime(&l, &format!("f{i}.txt"), old);
        set_mtime(&r, &format!("f{i}.txt"), old - Duration::from_secs(60));
    }
    let token = CancelToken::new();
    let t2 = token.clone();
    let mut seen_progress = 0;
    let s = compare_folders(&l, &r, &FolderOptions::default(), &token, &mut |ev| {
        if matches!(
            ev,
            FolderEvent::Progress(FolderProgress {
                phase: Phase::Compare,
                ..
            })
        ) {
            seen_progress += 1;
            t2.cancel();
        }
    })
    .unwrap();
    assert!(s.cancelled);
    assert_eq!(
        seen_progress, 1,
        "stops right after the chunk that observed the cancel"
    );
}

#[test]
fn missing_root_is_an_error() {
    let (_t, l, r) = setup();
    let err = compare_folders_collect(
        &l,
        &r.join("nope"),
        &FolderOptions::default(),
        &CancelToken::new(),
    );
    assert!(err.is_err());
}

#[test]
fn files_identical_streams() {
    let (_t, l, r) = setup();
    let big = vec![7u8; 300_000];
    write(&l, "a", &big);
    write(&r, "a", &big);
    let mut other = big.clone();
    *other.last_mut().unwrap() = 8;
    write(&r, "b", &other);
    let c = CancelToken::new();
    assert!(files_identical(&l.join("a"), &r.join("a"), &c).unwrap());
    assert!(!files_identical(&l.join("a"), &r.join("b"), &c).unwrap());
}

#[cfg(windows)]
#[test]
fn junction_is_not_followed() {
    let (_t, l, r) = setup();
    write(&l, "real/f.txt", b"1");
    // A junction pointing back at its parent would loop forever if followed.
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(l.join("loop"))
        .arg(&l)
        .output();
    if status.map(|o| o.status.success()).unwrap_or(false) {
        let (e, _) =
            compare_folders_collect(&l, &r, &FolderOptions::default(), &CancelToken::new())
                .unwrap();
        assert!(e.iter().any(|x| x.path == "loop"));
        assert!(!e.iter().any(|x| x.path.starts_with("loop/")));
    }
}

#[test]
fn content_mode_ignores_equal_mtime_and_size() {
    let (_t, l, r) = setup();
    let t = SystemTime::now() - Duration::from_secs(3600);
    write(&l, "f.txt", b"hello");
    write(&r, "f.txt", b"hellO");
    set_mtime(&l, "f.txt", t);
    set_mtime(&r, "f.txt", t);
    // Content mode must read the bytes even though size and mtime are identical.
    let (e, _) =
        compare_folders_collect(&l, &r, &FolderOptions::default(), &CancelToken::new()).unwrap();
    assert_eq!(status_of(&e, "f.txt"), EntryStatus::Different);
    // Quick mode trusts size + mtime.
    let opts = FolderOptions {
        compare_contents: false,
        ..Default::default()
    };
    let (e, _) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(status_of(&e, "f.txt"), EntryStatus::Same);
}

#[cfg(not(windows))]
#[test]
fn case_collisions_on_one_side_are_kept() {
    let (_t, l, r) = setup();
    write(&l, "A.txt", b"1");
    write(&l, "a.txt", b"2");
    // A case-insensitive file system (macOS APFS default) cannot hold both names.
    if std::fs::read_dir(&l).unwrap().count() < 2 {
        return;
    }
    write(&r, "a.txt", b"2");
    let opts = FolderOptions {
        case_insensitive: true,
        ..Default::default()
    };
    let (e, _) = compare_folders_collect(&l, &r, &opts, &CancelToken::new()).unwrap();
    assert_eq!(e.len(), 2);
    assert!(e.iter().any(|x| x.status == EntryStatus::Error));
}
