use std::fs;
use std::path::PathBuf;

use naran_core::io::{read_file, save_file, LineEnding};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

/// Reading then saving unmodified content must reproduce the file byte for byte.
#[test]
fn fixtures_round_trip_byte_exact() {
    let cases = [
        ("utf8.txt", "UTF-8", false, LineEnding::Lf),
        ("utf8_bom_crlf.txt", "UTF-8", true, LineEnding::CrLf),
        ("utf16le_bom.txt", "UTF-16LE", true, LineEnding::CrLf),
        ("utf16be_bom.txt", "UTF-16BE", true, LineEnding::CrLf),
        ("cp949.txt", "EUC-KR", false, LineEnding::CrLf),
    ];
    let dir = tempfile::tempdir().unwrap();
    for (name, enc, bom, eol) in cases {
        let c = read_file(fixture(name)).unwrap();
        assert!(!c.is_binary, "{name}");
        assert_eq!(c.encoding, enc, "{name}");
        assert_eq!(c.bom, bom, "{name}");
        assert_eq!(c.line_ending, eol, "{name}");
        assert!(!c.text.contains('\r'), "{name} must be LF normalized");
        assert!(!c.has_decode_errors, "{name}");

        let out = dir.path().join(name);
        save_file(&out, &c.text, &c.encoding, c.bom, c.line_ending).unwrap();
        assert_eq!(
            fs::read(&out).unwrap(),
            fs::read(fixture(name)).unwrap(),
            "{name}"
        );
    }
}

#[test]
fn korean_text_survives_legacy_and_utf16() {
    for name in ["cp949.txt", "utf16le_bom.txt", "utf16be_bom.txt"] {
        let c = read_file(fixture(name)).unwrap();
        assert_eq!(
            c.text, "안녕하세요. 나란 파일 비교 도구입니다.\n두 번째 줄입니다.\n",
            "{name}"
        );
    }
}

#[test]
fn mixed_and_binary_fixtures() {
    let m = read_file(fixture("mixed_eol.txt")).unwrap();
    assert!(m.mixed_line_endings);
    assert_eq!(m.line_ending, LineEnding::CrLf);
    assert_eq!(m.text, "a\nb\nc\nd\n");

    let b = read_file(fixture("binary.bin")).unwrap();
    assert!(b.is_binary);
    assert!(b.text.is_empty());
    assert_eq!(b.size, 8);
}

#[test]
fn missing_file_reports_path() {
    let err = read_file(fixture("does-not-exist.txt")).unwrap_err();
    assert!(err.to_string().contains("does-not-exist.txt"));
}
