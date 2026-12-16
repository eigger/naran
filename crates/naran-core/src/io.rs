//! File reading and saving with encoding, BOM and line ending preservation.
//!
//! [`read_file`] returns text normalized to LF (what the editor works with) plus the
//! metadata needed by [`save_file`] / [`encode_text`] to write the file back in its
//! original encoding, BOM and line ending style.
//!
//! Files with mixed line endings additionally carry [`FileContent::line_ending_runs`]; pass
//! it to [`save_file_with_endings`] / [`encode_text_with_endings`] to keep untouched lines
//! byte-identical instead of normalizing everything to the dominant style.

use std::borrow::Cow;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

/// Bytes inspected for NUL when deciding whether a file is binary.
const BINARY_SCAN_BYTES: usize = 8 * 1024;
/// Bytes fed to the legacy encoding detector.
const DETECT_SAMPLE_BYTES: usize = 1024 * 1024;
/// Invalid UTF-8 input is still decoded as UTF-8 (lossily) when each invalid sequence is
/// accompanied by at least this many valid multi-byte characters.
const NEARLY_UTF8_RATIO: usize = 8;

/// Line ending style. For files with mixed endings this is the dominant one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineEnding {
    Lf,
    CrLf,
    Cr,
}

impl LineEnding {
    pub fn as_str(self) -> &'static str {
        match self {
            LineEnding::Lf => "\n",
            LineEnding::CrLf => "\r\n",
            LineEnding::Cr => "\r",
        }
    }

    /// Default for files that contain no line break at all.
    pub fn platform_default() -> Self {
        if cfg!(windows) {
            LineEnding::CrLf
        } else {
            LineEnding::Lf
        }
    }
}

/// `count` consecutive line breaks of the same style (run-length encoding of the original
/// line endings, in file order).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EolRun {
    pub ending: LineEnding,
    pub count: u32,
}

/// A decoded file. `text` is LF-normalized.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// Decoded text with all line endings normalized to `\n`. Empty for binary files.
    pub text: String,
    /// Encoding label as accepted by [`encode_text`] (e.g. `UTF-8`, `UTF-16LE`, `EUC-KR`).
    pub encoding: String,
    /// Whether the file started with a BOM.
    pub bom: bool,
    /// Dominant line ending (CRLF > LF > CR on ties).
    pub line_ending: LineEnding,
    /// True if more than one line ending style was found. [`save_file`] normalizes to
    /// `line_ending`; use `line_ending_runs` with [`save_file_with_endings`] to keep them.
    pub mixed_line_endings: bool,
    /// Original per-line-break endings (run-length encoded), present only when
    /// `mixed_line_endings` is true. The n-th `\n` of `text` was originally the n-th break.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_ending_runs: Option<Vec<EolRun>>,
    /// True if the file looks binary (NUL byte in the first 8KB); `text` is empty.
    pub is_binary: bool,
    /// True if malformed sequences were replaced with U+FFFD while decoding.
    /// Saving such content is lossy.
    pub has_decode_errors: bool,
    /// Size of the file in bytes.
    pub size: u64,
    pub fingerprint: String,
}

/// Reads and decodes a file, auto-detecting the encoding.
pub fn read_file(path: impl AsRef<Path>) -> Result<FileContent> {
    let path = path.as_ref();
    let bytes = fs::read(path).map_err(|e| Error::io(path, e))?;
    Ok(decode_bytes(&bytes))
}

/// Reads a file decoding it with an explicit encoding (user override).
/// BOM of the matching encoding is still honored.
pub fn read_file_as(path: impl AsRef<Path>, encoding: &str) -> Result<FileContent> {
    let path = path.as_ref();
    let bytes = fs::read(path).map_err(|e| Error::io(path, e))?;
    decode_bytes_as(&bytes, encoding)
}

/// Decodes bytes, auto-detecting the encoding. Short legacy Korean text is only reliably
/// recognized when the system is Korean (see [`system_prefers_korean`]).
pub fn decode_bytes(bytes: &[u8]) -> FileContent {
    decode_bytes_hinted(bytes, system_prefers_korean())
}

/// Like [`decode_bytes`] with an explicit locale hint: when `korean` is true the legacy
/// encoding detector is biased towards EUC-KR (CP949), which matters for very short inputs.
pub fn decode_bytes_hinted(bytes: &[u8], korean: bool) -> FileContent {
    let (enc, bom_len) = sniff_bom(bytes);
    if let Some(enc) = enc {
        // A BOM is a strong signal; do not run binary detection for UTF-16 (NULs expected).
        return decode_with(bytes, enc, bom_len, true);
    }
    if is_binary(bytes) {
        return binary_result(bytes);
    }
    if std::str::from_utf8(bytes).is_ok() || is_nearly_utf8(bytes) {
        return decode_with(bytes, UTF_8, 0, false);
    }
    let sample = &bytes[..bytes.len().min(DETECT_SAMPLE_BYTES)];
    let mut det = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
    det.feed(sample, sample.len() == bytes.len());
    let guess = det.guess(
        korean.then_some(&b"kr"[..]),
        chardetng::Utf8Detection::Allow,
    );
    decode_with(bytes, guess, 0, false)
}

/// True if the input is invalid UTF-8 but overwhelmingly consists of valid multi-byte
/// UTF-8 (e.g. a UTF-8 file with one damaged byte). Such files are decoded as UTF-8 with
/// replacement characters (`has_decode_errors`) instead of being misread as a legacy code page.
fn is_nearly_utf8(bytes: &[u8]) -> bool {
    let (mut invalid, mut multibyte) = (0usize, 0usize);
    for chunk in bytes.utf8_chunks() {
        multibyte += chunk.valid().chars().filter(|c| !c.is_ascii()).count();
        if !chunk.invalid().is_empty() {
            invalid += 1;
        }
    }
    invalid > 0 && multibyte >= invalid * NEARLY_UTF8_RATIO
}

/// Whether the user/system is Korean: ANSI code page 949 or a `ko` user locale.
/// Computed once.
pub fn system_prefers_korean() -> bool {
    use std::sync::OnceLock;
    static KOREAN: OnceLock<bool> = OnceLock::new();
    *KOREAN.get_or_init(detect_korean_system)
}

#[cfg(windows)]
fn detect_korean_system() -> bool {
    use windows_sys::Win32::Globalization::{GetACP, GetUserDefaultLocaleName};
    // SAFETY: plain Win32 calls writing into a correctly sized local buffer.
    unsafe {
        if GetACP() == 949 {
            return true;
        }
        let mut buf = [0u16; 85]; // LOCALE_NAME_MAX_LENGTH
        let n = GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32);
        if n > 1 {
            let name = String::from_utf16_lossy(&buf[..(n as usize - 1)]);
            return name.to_ascii_lowercase().starts_with("ko");
        }
    }
    false
}

#[cfg(not(windows))]
fn detect_korean_system() -> bool {
    ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .any(|v| v.to_ascii_lowercase().starts_with("ko"))
}

/// Decodes bytes with an explicit encoding label.
pub fn decode_bytes_as(bytes: &[u8], encoding: &str) -> Result<FileContent> {
    let enc = lookup_encoding(encoding)?;
    let bom_len = match sniff_bom(bytes) {
        (Some(found), n) if found == enc => n,
        _ => 0,
    };
    if is_binary(bytes) && enc != UTF_16LE && enc != UTF_16BE {
        return Ok(binary_result(bytes));
    }
    Ok(decode_with(bytes, enc, bom_len, bom_len > 0))
}

fn binary_result(bytes: &[u8]) -> FileContent {
    FileContent {
        text: String::new(),
        encoding: "UTF-8".into(),
        bom: false,
        line_ending: LineEnding::platform_default(),
        mixed_line_endings: false,
        line_ending_runs: None,
        is_binary: true,
        has_decode_errors: false,
        size: bytes.len() as u64,
        fingerprint: fingerprint(bytes),
    }
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SCAN_BYTES)].contains(&0)
}

fn sniff_bom(bytes: &[u8]) -> (Option<&'static Encoding>, usize) {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (Some(UTF_8), 3)
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        (Some(UTF_16LE), 2)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        (Some(UTF_16BE), 2)
    } else {
        (None, 0)
    }
}

fn lookup_encoding(label: &str) -> Result<&'static Encoding> {
    Encoding::for_label(label.trim().as_bytes())
        .ok_or_else(|| Error::UnknownEncoding(label.to_string()))
}

fn decode_with(bytes: &[u8], enc: &'static Encoding, bom_len: usize, bom: bool) -> FileContent {
    let (text, had_errors) = {
        let (cow, had_errors) = enc.decode_without_bom_handling(&bytes[bom_len..]);
        (cow.into_owned(), had_errors)
    };
    let (text, line_ending, runs) = normalize_line_endings(text);
    FileContent {
        text,
        encoding: enc.name().to_string(),
        bom,
        line_ending,
        mixed_line_endings: runs.is_some(),
        line_ending_runs: runs,
        is_binary: false,
        has_decode_errors: had_errors,
        size: bytes.len() as u64,
        fingerprint: fingerprint(bytes),
    }
}

/// Counts line endings, picks the dominant one and converts everything to `\n`.
/// The run list is returned only when more than one style is present.
fn normalize_line_endings(text: String) -> (String, LineEnding, Option<Vec<EolRun>>) {
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let mut runs: Vec<EolRun> = Vec::new();
    let mut push = |ending: LineEnding| match runs.last_mut() {
        Some(r) if r.ending == ending => r.count += 1,
        _ => runs.push(EolRun { ending, count: 1 }),
    };
    let b = text.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\r' if b.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                push(LineEnding::CrLf);
                i += 1;
            }
            b'\r' => {
                cr += 1;
                push(LineEnding::Cr);
            }
            b'\n' => {
                lf += 1;
                push(LineEnding::Lf);
            }
            _ => {}
        }
        i += 1;
    }
    let kinds = [crlf, lf, cr].iter().filter(|&&n| n > 0).count();
    let ending = if kinds == 0 {
        LineEnding::platform_default()
    } else if crlf >= lf && crlf >= cr {
        LineEnding::CrLf
    } else if lf >= cr {
        LineEnding::Lf
    } else {
        LineEnding::Cr
    };
    let normalized = if crlf + cr > 0 {
        text.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        text
    };
    (normalized, ending, (kinds > 1).then_some(runs))
}

/// Converts LF-normalized editor text back to bytes: restores the line ending, encodes and
/// prepends the BOM when requested. Mixed endings are normalized to `line_ending`; see
/// [`encode_text_with_endings`] to preserve them.
///
/// Fails with [`Error::Unmappable`] if the text has characters the encoding cannot represent.
pub fn encode_text(
    text: &str,
    encoding: &str,
    bom: bool,
    line_ending: LineEnding,
) -> Result<Vec<u8>> {
    encode_text_with_endings(text, encoding, bom, line_ending, None)
}

/// Like [`encode_text`], but when `runs` is given the n-th `\n` of `text` is written with the
/// n-th original line ending (`FileContent::line_ending_runs`); line breaks beyond the
/// recorded ones (added lines) use `line_ending`. Unedited files round-trip byte-exactly;
/// after edits the mapping is purely by line-break index, so lines below an insertion or
/// deletion may pick up a neighbouring line's ending.
pub fn encode_text_with_endings(
    text: &str,
    encoding: &str,
    bom: bool,
    line_ending: LineEnding,
    runs: Option<&[EolRun]>,
) -> Result<Vec<u8>> {
    let enc = lookup_encoding(encoding)?;
    // Accept stray CR/CRLF from the caller so endings never get doubled.
    let text: Cow<str> = if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    };
    let text: Cow<str> = match runs.filter(|r| !r.is_empty()) {
        Some(runs) => Cow::Owned(apply_runs(&text, line_ending, runs)),
        None => match line_ending {
            LineEnding::Lf => text,
            other => Cow::Owned(text.replace('\n', other.as_str())),
        },
    };

    let mut out = Vec::with_capacity(text.len() + 4);
    if enc == UTF_16LE || enc == UTF_16BE {
        let le = enc == UTF_16LE;
        if bom {
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
        }
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        return Ok(out);
    }
    if enc == UTF_8 {
        if bom {
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        out.extend_from_slice(text.as_bytes());
        return Ok(out);
    }
    let (bytes, _, unmappable) = enc.encode(&text);
    if unmappable {
        return Err(Error::Unmappable(enc.name().to_string()));
    }
    out.extend_from_slice(&bytes);
    Ok(out)
}

/// Replaces each `\n` with the ending recorded for that break index (fallback: `default`).
fn apply_runs(text: &str, default: LineEnding, runs: &[EolRun]) -> String {
    let mut runs = runs.iter().copied();
    let mut current = runs.next();
    let mut used = 0u32;
    let mut next_ending = move || {
        while let Some(r) = current {
            if used < r.count {
                used += 1;
                return Some(r.ending);
            }
            current = runs.next();
            used = 0;
        }
        None
    };
    let mut out = String::with_capacity(text.len() + 16);
    let mut pieces = text.split('\n').peekable();
    while let Some(piece) = pieces.next() {
        out.push_str(piece);
        if pieces.peek().is_some() {
            out.push_str(next_ending().unwrap_or(default).as_str());
        }
    }
    out
}

/// Encodes and writes `text` atomically (see [`write_atomic`]). Mixed line endings are
/// normalized to `line_ending`.
pub fn save_file(
    path: impl AsRef<Path>,
    text: &str,
    encoding: &str,
    bom: bool,
    line_ending: LineEnding,
) -> Result<()> {
    save_file_with_endings(path, text, encoding, bom, line_ending, None)
}

/// Like [`save_file`] but preserves the original per-line endings of mixed files
/// (`runs` = `FileContent::line_ending_runs`); see [`encode_text_with_endings`].
pub fn save_file_with_endings(
    path: impl AsRef<Path>,
    text: &str,
    encoding: &str,
    bom: bool,
    line_ending: LineEnding,
    runs: Option<&[EolRun]>,
) -> Result<()> {
    let path = path.as_ref();
    let bytes = encode_text_with_endings(text, encoding, bom, line_ending, runs)?;
    write_atomic(path, &bytes)
}

pub fn fingerprint(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Fingerprint of a file on disk, streamed so large files are not loaded into memory; equals
/// [`fingerprint`] of its bytes. Returns `"missing"` for a file that does not exist (the value
/// the checked save uses as well). Opens with the default sharing, so it never blocks a writer.
pub fn file_fingerprint(path: &Path) -> Result<String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok("missing".into()),
        Err(e) => return Err(Error::io(path, e)),
    };
    reader_fingerprint(file).map_err(|e| Error::io(path, e))
}

fn reader_fingerprint(mut reader: impl Read) -> io::Result<String> {
    let mut digest = Sha256::new();
    let mut buffer = [0; 8192];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => return Ok(hex::encode(digest.finalize())),
            Ok(len) => digest.update(&buffer[..len]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

pub fn save_file_checked(
    path: &Path,
    text: &str,
    encoding: &str,
    bom: bool,
    line_ending: LineEnding,
    runs: Option<&[EolRun]>,
    expected: &str,
) -> Result<SaveOutcome> {
    let bytes = encode_text_with_endings(text, encoding, bom, line_ending, runs)?;
    write_atomic_checked(path, &bytes, Some(expected))
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveOutcome {
    Saved { fingerprint: String },
    Conflict { fingerprint: String },
}

fn open_for_save_check(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ};

        // Deny in-place writers while allowing ReplaceFileW to open the old file for deletion.
        options.share_mode(FILE_SHARE_DELETE | FILE_SHARE_READ);
    }
    options.open(path)
}

fn open_disk_state(path: &Path) -> Result<Option<fs::File>> {
    match open_for_save_check(path) {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::io(path, e)),
    }
}

fn disk_fingerprint(path: &Path, file: Option<&mut fs::File>) -> Result<String> {
    match file {
        Some(file) => reader_fingerprint(file).map_err(|e| Error::io(path, e)),
        None => Ok("missing".into()),
    }
}

#[cfg(windows)]
struct SaveLock(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl SaveLock {
    fn acquire() -> std::io::Result<Self> {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            CreateMutexExW, WaitForSingleObject, INFINITE, MUTEX_MODIFY_STATE,
            SYNCHRONIZATION_SYNCHRONIZE,
        };

        // One mutex covers aliased paths as well as separate Naran processes in this session.
        let name: Vec<u16> = "Local\\Naran.CheckedSave.5ef75586"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: name is NUL-terminated and the optional security attributes are null.
        let raw = unsafe {
            CreateMutexExW(
                std::ptr::null(),
                name.as_ptr(),
                0,
                MUTEX_MODIFY_STATE | SYNCHRONIZATION_SYNCHRONIZE,
            )
        };
        if raw.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: CreateMutexExW returned a valid handle owned by this thread.
        let handle = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(raw) };
        // SAFETY: handle remains valid until ownership is released and the guard is dropped.
        match unsafe { WaitForSingleObject(raw, INFINITE) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
            _ => Err(std::io::Error::last_os_error()),
        }
    }
}

#[cfg(windows)]
impl Drop for SaveLock {
    fn drop(&mut self) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::Threading::ReleaseMutex;

        // SAFETY: this private guard is acquired and dropped on the same thread.
        unsafe { ReleaseMutex(self.0.as_raw_handle()) };
    }
}

/// Path of the per-user lock file shared by every Naran process of this user (counterpart of the
/// Windows named mutex). Prefers `$XDG_RUNTIME_DIR`; otherwise the temp dir with a per-user name.
#[cfg(unix)]
fn save_lock_path() -> PathBuf {
    use std::os::unix::fs::MetadataExt;

    const NAME: &str = "naran-checked-save-5ef75586";
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from) {
        if dir.is_absolute() {
            return dir.join(format!("{NAME}.lock"));
        }
    }
    let owner = std::env::var_os("HOME")
        .and_then(|home| fs::metadata(home).ok())
        .map(|md| md.uid().to_string())
        .or_else(|| std::env::var("USER").ok().filter(|u| !u.is_empty()));
    let file = match owner {
        Some(owner) => format!("{NAME}-{owner}.lock"),
        None => format!("{NAME}.lock"),
    };
    std::env::temp_dir().join(file)
}

/// Cross-process save lock: an exclusive advisory lock on a per-user lock file. The lock belongs
/// to the open file description, so it also serializes threads of this process and is released
/// when the file is dropped (or the process dies).
#[cfg(unix)]
struct SaveLock {
    _file: fs::File,
}

#[cfg(unix)]
impl SaveLock {
    fn acquire() -> std::io::Result<Self> {
        use std::fs::TryLockError;
        use std::os::unix::fs::OpenOptionsExt;
        use std::time::{Duration, Instant};

        let file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(save_lock_path())?;
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self { _file: file }),
                Err(TryLockError::Error(e)) => return Err(e),
                Err(TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "another Naran save is in progress",
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
    }
}

fn verify_save_target(path: &Path, target: &Path) -> Result<()> {
    if resolve_target(path)? == target {
        Ok(())
    } else {
        Err(Error::io(
            path,
            std::io::Error::other("save target changed"),
        ))
    }
}

#[cfg(windows)]
fn windows_file_id(file: &fs::File) -> std::io::Result<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns a live handle and info is writable for the duration of the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

#[cfg(unix)]
fn unix_file_id(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;

    let metadata = file.metadata()?;
    Ok((metadata.dev(), metadata.ino()))
}

fn save_checked_temp(
    path: &Path,
    target: &Path,
    tmp: tempfile::TempPath,
    expected: &str,
    saved: String,
) -> Result<SaveOutcome> {
    let _lock = SaveLock::acquire().map_err(|e| Error::io(path, e))?;
    verify_save_target(path, target)?;
    let mut current = open_disk_state(target)?;
    let observed = disk_fingerprint(target, current.as_mut())?;
    if observed != expected {
        return Ok(SaveOutcome::Conflict {
            fingerprint: observed,
        });
    }
    verify_save_target(path, target)?;
    if let Some(file) = current.as_ref() {
        let metadata = file.metadata().map_err(|e| Error::io(target, e))?;
        #[cfg(windows)]
        {
            // Another process may rename the path despite the write-sharing restriction.
            // Reopen it after hashing to catch paths swapped while checking a large file.
            let mut latest = open_disk_state(target)?;
            let latest_id = latest
                .as_ref()
                .map(windows_file_id)
                .transpose()
                .map_err(|e| Error::io(target, e))?;
            let current_id = windows_file_id(file).map_err(|e| Error::io(target, e))?;
            if latest_id != Some(current_id) {
                return Ok(SaveOutcome::Conflict {
                    fingerprint: disk_fingerprint(target, latest.as_mut())?,
                });
            }
        }
        #[cfg(unix)]
        {
            // Reopen after hashing to catch a path swapped by a process that ignores the lock.
            let mut latest = open_disk_state(target)?;
            let latest_id = latest
                .as_ref()
                .map(unix_file_id)
                .transpose()
                .map_err(|e| Error::io(target, e))?;
            let current_id = unix_file_id(file).map_err(|e| Error::io(target, e))?;
            if latest_id != Some(current_id) {
                return Ok(SaveOutcome::Conflict {
                    fingerprint: disk_fingerprint(target, latest.as_mut())?,
                });
            }
        }
        // Keep the read handle alive across replacement so Windows continues to deny writers.
        // Path-based ReplaceFileW can still race with an uncoordinated rename after revalidation.
        replace_target(&tmp, target, Some(&metadata))?;
    } else if let Some(fingerprint) = persist_missing_target(tmp, target)? {
        return Ok(SaveOutcome::Conflict { fingerprint });
    }
    Ok(SaveOutcome::Saved { fingerprint: saved })
}

fn persist_missing_target(tmp: tempfile::TempPath, target: &Path) -> Result<Option<String>> {
    match tmp.persist_noclobber(target) {
        Ok(()) => Ok(None),
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
            let mut current = open_disk_state(target)?;
            disk_fingerprint(target, current.as_mut()).map(Some)
        }
        Err(e) => Err(Error::io(target, e.error)),
    }
}

/// Resolves a symlink to the file it points at so the link itself is never replaced.
fn resolve_target(path: &Path) -> Result<PathBuf> {
    match fs::symlink_metadata(path) {
        Ok(md) if md.file_type().is_symlink() => {
            let real = fs::canonicalize(path).map_err(|e| Error::io(path, e))?;
            Ok(strip_verbatim(real))
        }
        _ => Ok(path.to_path_buf()),
    }
}

/// `\\?\C:\x` -> `C:\x` and `\\?\UNC\s\x` -> `\\s\x` (only for paths short enough that the
/// verbatim prefix is not needed).
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let Some(s) = p.to_str() else { return p };
    if s.len() >= 240 {
        return p;
    }
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if rest.as_bytes().get(1) == Some(&b':') {
            return PathBuf::from(rest);
        }
    }
    p
}

/// Stages and flushes the new bytes before replacing the original file:
///
/// 1. the data goes to a temp file in the same folder and is flushed to disk;
/// 2. only then the temp file replaces the target (Windows: `ReplaceFileW`, which keeps
///    the target's attributes such as hidden/system, ACL, creation time and alternate data
///    streams; elsewhere: rename with the old permissions).
///
/// There is deliberately **no fallback to overwriting in place**: a full disk or a locked
/// file returns the error and the original stays intact. Symlinks are resolved and the
/// real target is replaced. Read-only targets are rejected before anything is written.
/// Needs permission to create files in the target's folder.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    write_atomic_checked(path, bytes, None).map(|_| ())
}

fn write_atomic_checked(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<SaveOutcome> {
    let target = resolve_target(path)?;
    let existing = match fs::metadata(&target) {
        Ok(m) => Some(m),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(Error::io(&target, e)),
    };
    if let Some(m) = &existing {
        if m.is_dir() {
            return Err(Error::io(
                &target,
                std::io::Error::other("target is a directory"),
            ));
        }
        if m.permissions().readonly() {
            return Err(Error::io(
                &target,
                std::io::Error::new(std::io::ErrorKind::PermissionDenied, "file is read-only"),
            ));
        }
    }
    let dir = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut tmp = tempfile::Builder::new()
        .prefix(".naran-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(|e| Error::io(&target, e))?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| Error::io(&target, e))?;
    // Closes the handle but keeps (and, on failure, deletes) the file.
    let tmp_path = tmp.into_temp_path();
    let saved = fingerprint(bytes);
    if let Some(expected) = expected {
        return save_checked_temp(path, &target, tmp_path, expected, saved);
    }
    replace_target(&tmp_path, &target, existing.as_ref())?;
    Ok(SaveOutcome::Saved { fingerprint: saved })
}

#[cfg(windows)]
fn replace_target(
    tmp: &tempfile::TempPath,
    target: &Path,
    existing: Option<&fs::Metadata>,
) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_MERGE_ERRORS};

    if existing.is_none() {
        // Brand new file: a plain rename is enough.
        return fs::rename(tmp, target).map_err(|e| Error::io(target, e));
    }
    let wide = |p: &Path| -> Vec<u16> {
        let mut s = p.as_os_str().to_os_string();
        // Long absolute drive paths need the verbatim prefix for the raw Win32 call.
        if let Some(str_path) = p.to_str() {
            let b = str_path.as_bytes();
            if str_path.len() >= 240 && b.get(1) == Some(&b':') && !str_path.starts_with(r"\\?\") {
                s = std::ffi::OsString::from(format!(r"\\?\{str_path}"));
            }
        }
        s.encode_wide().chain(std::iter::once(0)).collect()
    };
    let (replaced, replacement) = (wide(target), wide(tmp));
    // SAFETY: both buffers are NUL terminated and outlive the call; optional pointers are null.
    let ok = unsafe {
        ReplaceFileW(
            replaced.as_ptr(),
            replacement.as_ptr(),
            std::ptr::null(),
            REPLACEFILE_IGNORE_MERGE_ERRORS,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ok == 0 {
        return Err(Error::io(target, std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_target(
    tmp: &tempfile::TempPath,
    target: &Path,
    existing: Option<&fs::Metadata>,
) -> Result<()> {
    if let Some(meta) = existing {
        // Keep the permissions of the original (best effort).
        let _ = fs::set_permissions(tmp, meta.permissions());
    }
    fs::rename(tmp, target).map_err(|e| Error::io(target, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_fingerprint_matches_the_byte_fingerprint_and_reports_missing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.txt");
        assert_eq!(file_fingerprint(&path).unwrap(), "missing");
        fs::write(&path, b"hello").unwrap();
        assert_eq!(
            fingerprint(b"hello"),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert_eq!(file_fingerprint(&path).unwrap(), fingerprint(b"hello"));
    }

    fn roundtrip(bytes: &[u8]) -> FileContent {
        let c = decode_bytes(bytes);
        assert!(!c.is_binary);
        let back = encode_text_with_endings(
            &c.text,
            &c.encoding,
            c.bom,
            c.line_ending,
            c.line_ending_runs.as_deref(),
        )
        .unwrap();
        assert_eq!(back, bytes, "round trip must be byte exact");
        c
    }

    #[test]
    fn checked_save_detects_changes_deletion_and_retries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, b"original\r\n").unwrap();
        let opened = read_file(&path).unwrap();
        fs::write(&path, b"original\n").unwrap();
        let save = |expected: &str| {
            save_file_checked(
                &path,
                "edited\n",
                "UTF-8",
                false,
                LineEnding::CrLf,
                None,
                expected,
            )
            .unwrap()
        };
        let observed = match save(&opened.fingerprint) {
            SaveOutcome::Conflict { fingerprint } => fingerprint,
            _ => panic!("external edit must conflict"),
        };
        assert_eq!(fs::read(&path).unwrap(), b"original\n");
        fs::write(&path, b"changed again").unwrap();
        assert!(matches!(save(&observed), SaveOutcome::Conflict { .. }));
        fs::remove_file(&path).unwrap();
        assert!(
            matches!(save(&observed), SaveOutcome::Conflict { fingerprint } if fingerprint == "missing")
        );
        let saved = match save("missing") {
            SaveOutcome::Saved { fingerprint } => fingerprint,
            _ => panic!("explicit recreation should save"),
        };
        assert_eq!(fs::read(&path).unwrap(), b"edited\r\n");
        assert_eq!(saved, read_file(&path).unwrap().fingerprint);
        assert!(matches!(save(&saved), SaveOutcome::Saved { .. }));
    }

    #[test]
    fn simultaneous_checked_saves_of_the_same_version_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, b"original").unwrap();
        let expected = read_file(&path).unwrap().fingerprint;
        let start = std::sync::Barrier::new(2);
        let (first, second) = std::thread::scope(|scope| {
            let save = |text| {
                start.wait();
                save_file_checked(&path, text, "UTF-8", false, LineEnding::Lf, None, &expected)
                    .unwrap()
            };
            let first = scope.spawn(move || save("first"));
            let second = scope.spawn(move || save("second"));
            (first.join().unwrap(), second.join().unwrap())
        });
        let (saved, observed) = match (first, second) {
            (
                SaveOutcome::Saved { fingerprint: saved },
                SaveOutcome::Conflict {
                    fingerprint: observed,
                },
            )
            | (
                SaveOutcome::Conflict {
                    fingerprint: observed,
                },
                SaveOutcome::Saved { fingerprint: saved },
            ) => (saved, observed),
            results => panic!("expected one save and one conflict, got {results:?}"),
        };
        assert_eq!(saved, observed);
        assert_eq!(saved, read_file(&path).unwrap().fingerprint);
    }

    #[test]
    fn publishing_a_missing_target_cannot_overwrite_a_new_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        let mut staged = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        staged.write_all(b"local edits").unwrap();
        fs::write(&path, b"external recreation").unwrap();

        let observed = persist_missing_target(staged.into_temp_path(), &path).unwrap();

        assert_eq!(observed, Some(fingerprint(b"external recreation")));
        assert_eq!(fs::read(&path).unwrap(), b"external recreation");
    }

    #[cfg(unix)]
    #[test]
    fn save_lock_is_exclusive_across_open_file_descriptions() {
        use std::fs::TryLockError;

        let guard = SaveLock::acquire().unwrap();
        let other = fs::File::open(save_lock_path()).unwrap();
        assert!(matches!(other.try_lock(), Err(TryLockError::WouldBlock)));
        drop(guard);
        // Other tests may briefly hold the lock while saving, so retry for a short while.
        let mut acquired = false;
        for _ in 0..200 {
            if other.try_lock().is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(acquired, "lock must be released when the guard is dropped");
    }

    #[cfg(windows)]
    #[test]
    fn checked_save_refuses_an_existing_writer_even_when_bytes_match() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file.txt");
        fs::write(&path, b"original").unwrap();
        let expected = read_file(&path).unwrap().fingerprint;
        let writer = fs::OpenOptions::new().write(true).open(&path).unwrap();
        let result = save_file_checked(
            &path,
            "new",
            "UTF-8",
            false,
            LineEnding::Lf,
            None,
            &expected,
        );
        assert!(
            matches!(result, Err(Error::Io { source, .. }) if source.raw_os_error() == Some(32))
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
        drop(writer);
    }

    #[test]
    fn utf8_plain_lf() {
        let c = roundtrip("hello\nworld\n".as_bytes());
        assert_eq!(c.encoding, "UTF-8");
        assert!(!c.bom);
        assert_eq!(c.line_ending, LineEnding::Lf);
        assert!(!c.mixed_line_endings);
        assert!(c.line_ending_runs.is_none());
    }

    #[test]
    fn utf8_bom_crlf() {
        let mut b = vec![0xEF, 0xBB, 0xBF];
        b.extend_from_slice("가나다\r\nabc\r\n".as_bytes());
        let c = roundtrip(&b);
        assert!(c.bom);
        assert_eq!(c.line_ending, LineEnding::CrLf);
        assert_eq!(c.text, "가나다\nabc\n");
    }

    #[test]
    fn utf16_le_and_be() {
        for (le, name) in [(true, "UTF-16LE"), (false, "UTF-16BE")] {
            let mut b = if le {
                vec![0xFF, 0xFE]
            } else {
                vec![0xFE, 0xFF]
            };
            for u in "한글 😀\r\nline2".encode_utf16() {
                b.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
            }
            let c = roundtrip(&b);
            assert_eq!(c.encoding, name);
            assert!(c.bom);
            assert_eq!(c.text, "한글 😀\nline2");
        }
    }

    #[test]
    fn cp949_detected_and_roundtrips() {
        let (b, _, bad) = encoding_rs::EUC_KR
            .encode("안녕하세요. 나란은 파일 비교 도구입니다.\r\n한글 인코딩 테스트\r\n");
        assert!(!bad);
        let c = roundtrip(&b);
        assert_eq!(c.encoding, "EUC-KR");
        assert!(c.text.starts_with("안녕하세요"));
    }

    #[test]
    fn short_korean_text_with_korean_hint() {
        for s in ["가", "한글", "한글\r\n"] {
            let (b, _, bad) = encoding_rs::EUC_KR.encode(s);
            assert!(!bad);
            let c = decode_bytes_hinted(&b, true);
            assert_eq!(c.encoding, "EUC-KR", "{s}");
            assert_eq!(c.text, s.replace("\r\n", "\n"));
            assert!(!c.has_decode_errors);
        }
    }

    #[test]
    fn nearly_valid_utf8_stays_utf8() {
        let mut b = "한글 텍스트입니다. 거의 다 정상인 UTF-8 파일.\n"
            .as_bytes()
            .to_vec();
        b.push(0xFF); // one damaged byte
        b.extend_from_slice("끝\n".as_bytes());
        let c = decode_bytes_hinted(&b, false);
        assert_eq!(c.encoding, "UTF-8");
        assert!(c.has_decode_errors);
        assert!(c.text.contains("한글 텍스트입니다"));
        assert!(c.text.contains('\u{FFFD}'));
        // Legacy text must not be mistaken for damaged UTF-8.
        let (legacy, _, _) = encoding_rs::EUC_KR.encode("안녕하세요. 나란은 파일 비교 도구입니다.");
        assert_ne!(decode_bytes_hinted(&legacy, true).encoding, "UTF-8");
        // Latin-1 style single high byte has no valid multi-byte context.
        assert!(!decode_bytes_hinted(b"caf\xE9 au lait", false).has_decode_errors);
    }

    #[test]
    fn line_ending_variants() {
        assert_eq!(roundtrip(b"a\rb\rc\r").line_ending, LineEnding::Cr);
        assert_eq!(roundtrip(b"a\r\nb\r\n").line_ending, LineEnding::CrLf);
        let none = decode_bytes(b"no newline");
        assert_eq!(none.line_ending, LineEnding::platform_default());
        assert!(!none.mixed_line_endings);
    }

    #[test]
    fn mixed_line_endings_pick_dominant() {
        let c = decode_bytes(b"a\r\nb\r\nc\nd\n");
        assert!(c.mixed_line_endings);
        assert_eq!(c.line_ending, LineEnding::CrLf);
        assert_eq!(c.text, "a\nb\nc\nd\n");
        // Plain save normalizes to the dominant style.
        let out = encode_text(&c.text, &c.encoding, c.bom, c.line_ending).unwrap();
        assert_eq!(out, b"a\r\nb\r\nc\r\nd\r\n");
    }

    #[test]
    fn mixed_line_endings_are_preserved_per_line() {
        let src = b"a\r\nb\rc\r\nd\ne\n";
        let c = roundtrip(src); // byte exact through the runs
        let runs = c.line_ending_runs.clone().unwrap();
        assert_eq!(runs.iter().map(|r| r.count).sum::<u32>(), 5);
        assert_eq!(runs.len(), 4);
        // Editing a line keeps the other endings; a new trailing line uses the dominant style.
        let edited = "a\nB\nc\nd\ne\nf\n";
        let out = encode_text_with_endings(
            edited,
            &c.encoding,
            c.bom,
            c.line_ending,
            c.line_ending_runs.as_deref(),
        )
        .unwrap();
        assert_eq!(out, b"a\r\nB\rc\r\nd\ne\nf\r\n");
    }

    #[test]
    fn binary_detection() {
        let c = decode_bytes(&[0x89, b'P', b'N', b'G', 0, 1, 2]);
        assert!(c.is_binary);
        assert!(c.text.is_empty());
    }

    #[test]
    fn empty_file() {
        let c = roundtrip(b"");
        assert_eq!(c.text, "");
    }

    #[test]
    fn unmappable_is_an_error() {
        let err = encode_text("😀", "EUC-KR", false, LineEnding::Lf).unwrap_err();
        assert!(matches!(err, Error::Unmappable(_)));
    }

    #[test]
    fn explicit_encoding_override() {
        let (b, _, _) = encoding_rs::SHIFT_JIS.encode("こんにちは");
        let c = decode_bytes_as(&b, "shift_jis").unwrap();
        assert_eq!(c.text, "こんにちは");
        assert!(decode_bytes_as(&b, "nope").is_err());
    }

    #[test]
    fn save_is_atomic_and_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        save_file(&p, "one\ntwo\n", "UTF-8", true, LineEnding::CrLf).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"\xEF\xBB\xBFone\r\ntwo\r\n");
        save_file(&p, "x", "UTF-8", false, LineEnding::Lf).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"x");
        // No temp files left behind.
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn read_only_file_errors_and_is_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("ro.txt");
        fs::write(&p, b"original").unwrap();
        let mut perm = fs::metadata(&p).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&p, perm.clone()).unwrap();
        assert!(save_file(&p, "new", "UTF-8", false, LineEnding::Lf).is_err());
        assert_eq!(fs::read(&p).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        #[allow(clippy::permissions_set_readonly_false)]
        {
            perm.set_readonly(false);
            fs::set_permissions(&p, perm).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn hidden_attribute_and_creation_time_survive_save() {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_TEMPORARY,
        };
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("h.txt");
        fs::write(&p, b"old").unwrap();
        let wide: Vec<u16> = std::os::windows::ffi::OsStrExt::encode_wide(p.as_os_str())
            .chain(Some(0))
            .collect();
        assert_ne!(
            unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_HIDDEN) },
            0
        );
        let before = fs::metadata(&p).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        save_file(&p, "new", "UTF-8", false, LineEnding::Lf).unwrap();
        let after = fs::metadata(&p).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        assert_ne!(
            after.file_attributes() & FILE_ATTRIBUTE_HIDDEN,
            0,
            "hidden lost"
        );
        assert_eq!(after.file_attributes() & FILE_ATTRIBUTE_TEMPORARY, 0);
        assert_eq!(before.creation_time(), after.creation_time());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn saving_through_a_symlink_updates_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.txt");
        let link = dir.path().join("link.txt");
        fs::write(&real, b"old").unwrap();
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&real, &link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real, &link);
        if made.is_err() {
            eprintln!("skipping: cannot create symlinks here (needs developer mode)");
            return;
        }
        save_file(&link, "new", "UTF-8", false, LineEnding::Lf).unwrap();
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"new");
        assert_eq!(fs::read(&link).unwrap(), b"new");
    }

    #[test]
    fn strip_verbatim_prefixes() {
        assert_eq!(
            strip_verbatim(PathBuf::from(r"\\?\C:\a\b.txt")),
            PathBuf::from(r"C:\a\b.txt")
        );
        assert_eq!(
            strip_verbatim(PathBuf::from(r"\\?\UNC\srv\share\f")),
            PathBuf::from(r"\\srv\share\f")
        );
        assert_eq!(
            strip_verbatim(PathBuf::from("rel/x")),
            PathBuf::from("rel/x")
        );
    }
}
