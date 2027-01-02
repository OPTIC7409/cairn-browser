//! Read every byte before offering file release. The remote client accepts
//! only a fixed-length digest, never a path, filename, URL, or file contents.
mod platform;
use crate::policy;
pub(crate) use platform::open_regular;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
        Arc, Weak,
    },
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

pub type SessionKey = Zeroizing<String>;

#[cfg(any(all(target_os = "macos", feature = "appkit"), test))]
pub fn requires_review(mime: &str, disposition: &str, displayable: bool) -> bool {
    let kind = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    !displayable
        || matches!(
            kind.as_str(),
            "application/pdf" | "application/x-pdf" | "application/octet-stream"
        )
        || disposition
            .trim_start()
            .to_ascii_lowercase()
            .starts_with("attachment")
}

pub const VT_UNSET: &str = "No session key. Fingerprint lookup unavailable.";
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Checked,
    Incomplete,
    Blocked,
}
#[derive(Serialize, Debug, Clone)]
pub struct ResultLine {
    pub level: Level,
    pub message: String,
}
impl ResultLine {
    fn no(msg: &str) -> Self {
        Self {
            level: Level::Incomplete,
            message: msg.into(),
        }
    }
    fn flag(msg: &str) -> Self {
        Self {
            level: Level::Blocked,
            message: msg.into(),
        }
    }
    fn ok(msg: &str) -> Self {
        Self {
            level: Level::Checked,
            message: msg.into(),
        }
    }
}
#[derive(Serialize, Clone)]
pub struct Report {
    pub digest: String,
    pub size: u64,
    pub local: ResultLine,
    pub av: ResultLine,
    pub reputation: ResultLine,
}
impl Report {
    pub fn level(&self) -> Level {
        let lines = [&self.local, &self.av, &self.reputation];
        if lines.iter().any(|l| l.level == Level::Blocked) {
            Level::Blocked
        } else if lines.iter().any(|l| l.level == Level::Incomplete) {
            Level::Incomplete
        } else {
            Level::Checked
        }
    }
}

pub fn clean_name(name: &str) -> String {
    let mut s = String::new();
    for c in name.chars().filter(|&c| !policy::unsafe_char(c)) {
        s.push(if platform::forbidden(c) { '_' } else { c });
    }
    let s = s.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if s.is_empty() {
        return "download.bin".into();
    }
    let prefixed;
    let s = if platform::reserved(s) {
        prefixed = format!("_{s}");
        &prefixed[..]
    } else {
        s
    };
    if s.len() <= 200 {
        return s.to_owned();
    }
    // A long suggested basename must not hide the final extension.
    let suffix = s
        .rfind('.')
        .map(|i| &s[i..])
        .filter(|ext| ext.len() <= 40)
        .unwrap_or(".bin");
    let mut end = 197 - suffix.len();
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...{suffix}", &s[..end])
}

/// Upload the exact private snapshot we scanned. A page never receives the
/// user's original path, and later edits to the original do not change the copy.
fn snapshot(path: &Path, destination: &Path, cancel: &AtomicBool) -> io::Result<()> {
    if cancel.load(Ordering::Relaxed) {
        return Err(io::ErrorKind::Interrupted.into());
    }
    let mut source = open_regular(path)?;
    let initial = source.metadata()?;
    let mut target = platform::create_copy(destination)?;
    let mut buf = vec![0u8; 65536];
    let mut total = 0_u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let count = source.read(&mut buf)?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > initial.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        target.write_all(&buf[..count])?;
    }
    if total != initial.len() || initial.modified()? != source.metadata()?.modified()? {
        return Err(io::ErrorKind::InvalidData.into());
    }
    target.flush()?;
    #[cfg(windows)]
    {
        let mut permissions = target.metadata()?.permissions();
        permissions.set_readonly(true);
        target.set_permissions(permissions)?;
    }
    Ok(())
}

struct Inspection {
    digest: [u8; 32],
    size: u64,
    local: ResultLine,
}
fn inspect(path: &Path, name: &str, cancel: &AtomicBool) -> io::Result<Inspection> {
    let mut file = open_regular(path)?;
    let mut hash = Sha256::new();
    let mut size = 0;
    let mut buffer = vec![0u8; 65536 + 32];
    let mut overlap = 0;
    let mut header = Vec::new();
    let mut pdf_active = false;
    let mut pdf_encrypted = false;
    let mut photo_data = false;
    let mut zip_protected = false;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let n = file.read(&mut buffer[overlap..])?;
        if n == 0 {
            break;
        }
        let end = overlap + n;
        hash.update(&buffer[overlap..end]);
        if header.len() < 16 {
            header.extend_from_slice(&buffer[overlap..end.min(overlap + 16 - header.len())]);
        }
        if header.starts_with(b"%PDF-") && !pdf_active {
            pdf_active = [
                b"/OpenAction".as_slice(),
                b"/JavaScript",
                b"/Launch",
                b"/EmbeddedFile",
            ]
            .iter()
            .any(|key| {
                buffer[..end]
                    .windows(key.len())
                    .any(|w| w.eq_ignore_ascii_case(key))
            });
        }
        if header.starts_with(b"%PDF-") && !pdf_encrypted {
            pdf_encrypted = buffer[..end].windows(8).any(|w| w == b"/Encrypt");
        }
        if header.starts_with(b"PK") && !zip_protected {
            zip_protected = buffer[..end]
                .windows(7)
                .any(|w| w.starts_with(b"PK\x03\x04") && w[6] & 1 != 0);
        }
        if !photo_data
            && (header.starts_with(&[255, 216, 255])
                || header.starts_with(b"\x89PNG")
                || header.get(4..8) == Some(b"ftyp")
                || header.starts_with(b"RIFF"))
        {
            photo_data = [
                b"Exif\0\0".as_slice(),
                b"eXIf",
                b"exif:GPS",
                b"com.apple.quicktime.location",
            ]
            .iter()
            .any(|key| buffer[..end].windows(key.len()).any(|w| w == *key));
        }
        size += n as u64;
        overlap = 32.min(end);
        buffer.copy_within(end - overlap..end, 0);
    }
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let local = if size == 0 {
        ResultLine::no("Empty file. Content could not be verified.")
    } else if pdf_encrypted {
        ResultLine::no("This PDF may be encrypted. Parts may be unreadable to scanners.")
    } else if pdf_active {
        ResultLine::no("PDF contains an action, script or embedded file. Review its source.")
    } else if photo_data {
        ResultLine::no(
            "This file contains metadata that may include a location, date or device details.",
        )
    } else if zip_protected {
        ResultLine::no("Encrypted ZIP. Its contents could not be inspected.")
    } else if header.starts_with(b"PK")
        || matches!(
            ext.as_str(),
            "zip" | "7z" | "rar" | "tar" | "gz" | "xz" | "docx" | "xlsx" | "pptx"
        )
    {
        ResultLine::no("Archive or packaged document. Contents may be nested or encrypted.")
    } else if header.starts_with(b"MZ")
        || header.starts_with(b"#!")
        || header.starts_with(b"\x7fELF")
        || header.starts_with(&[0xcf, 0xfa, 0xed, 0xfe])
        || header.starts_with(&[0xca, 0xfe, 0xba, 0xbe])
        || matches!(
            ext.as_str(),
            "app"
                | "dmg"
                | "pkg"
                | "command"
                | "desktop"
                | "appimage"
                | "deb"
                | "rpm"
                | "flatpakref"
                | "flatpak"
                | "snap"
                | "sh"
                | "js"
                | "py"
                | "exe"
                | "com"
                | "msi"
                | "msp"
                | "msix"
                | "msixbundle"
                | "appx"
                | "appxbundle"
                | "appinstaller"
                | "scr"
                | "cpl"
                | "reg"
                | "hta"
                | "wsf"
                | "dll"
                | "html"
                | "htm"
                | "svg"
                | "scpt"
                | "jar"
                | "docm"
                | "xlsm"
                | "mobileconfig"
                | "webloc"
                | "url"
                | "ps1"
                | "vbs"
                | "bat"
                | "cmd"
                | "lnk"
                | "scptd"
        )
    {
        ResultLine::no("This file may run code or change settings.")
    } else if (ext == "pdf" && !header.starts_with(b"%PDF-"))
        || (ext == "png" && !header.starts_with(b"\x89PNG"))
        || (matches!(ext.as_str(), "jpg" | "jpeg") && !header.starts_with(&[255, 216, 255]))
    {
        ResultLine::no("File header does not match its extension.")
    } else {
        ResultLine::ok("File fingerprint and basic file-type checks complete.")
    };
    Ok(Inspection {
        digest: hash.finalize().into(),
        size,
        local,
    })
}
fn digest_string(digest: &[u8; 32]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

// An installed ClamAV command is optional. Use fixed locations and pass an open
// input stream. No untrusted names, command-line options, or shell invocation.
fn antivirus(path: &Path, cancel: &AtomicBool) -> ResultLine {
    if cancel.load(Ordering::Relaxed) {
        return ResultLine::no("ClamAV check cancelled.");
    }
    let Some(exe) = platform::CLAM
        .iter()
        .copied()
        .find(|p| Path::new(p).is_file())
    else {
        return ResultLine::no("ClamAV unavailable on this device.");
    };
    let Ok(f) = open_regular(path) else {
        return ResultLine::no("Could not open the file for antivirus scanning.");
    };
    let mut command = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        if let Some(folder) = Path::new(exe).parent() {
            command.current_dir(folder);
        }
    }
    let Ok(mut child) = command
        .args([
            "--no-summary",
            "--alert-exceeds-max=yes",
            "--alert-encrypted=yes",
            "-",
        ])
        .stdin(f)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return ResultLine::no("ClamAV could not start.");
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => {
                let mut output = String::new();
                if let Some(pipe) = child.stdout.take() {
                    let _ = pipe.take(4096).read_to_string(&mut output);
                }
                return match s.code() {
                    Some(0) if output.lines().any(|s| s.ends_with(": OK")) => {
                        ResultLine::ok("ClamAV reported no detection.")
                    }
                    Some(1)
                        if output.contains("Heuristics.Limits.Exceeded")
                            || output.contains("Heuristics.Encrypted") =>
                    {
                        ResultLine::no("ClamAV could not inspect all contents.")
                    }
                    Some(1) => ResultLine::flag("ClamAV flagged this file. Release blocked."),
                    _ => ResultLine::no("ClamAV did not finish. Check its signature database."),
                };
            }
            Ok(None)
                if !cancel.load(Ordering::Relaxed)
                    && started.elapsed() < Duration::from_secs(90) =>
            {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return ResultLine::no("ClamAV was interrupted or timed out.");
            }
        }
    }
}

pub fn valid_key(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn classify_response(status: u16, data: &[u8], expected: &str) -> ResultLine {
    match status {
        404 => return ResultLine::no("VirusTotal has no report for this file."),
        401 | 403 => return ResultLine::no("VirusTotal rejected the session key."),
        204 | 429 => return ResultLine::no("VirusTotal request limit reached."),
        200 => {}
        _ => return ResultLine::no("VirusTotal lookup failed."),
    }
    let incomplete = || ResultLine::no("VirusTotal returned an incomplete report.");
    let Ok(v) = serde_json::from_slice::<Value>(data) else {
        return incomplete();
    };
    if v["data"]["id"].as_str() != Some(expected) {
        return incomplete();
    }
    let stats = &v["data"]["attributes"]["last_analysis_stats"];
    let bad = stats["malicious"].as_u64().unwrap_or(0);
    let suspicious = stats["suspicious"].as_u64().unwrap_or(0);
    if bad > 0 || suspicious > 0 {
        return ResultLine::flag(&format!(
            "VirusTotal reported {bad} malicious and {suspicious} suspicious verdicts."
        ));
    }
    if !stats["malicious"].is_u64()
        || !stats["suspicious"].is_u64()
        || (stats["undetected"].as_u64().unwrap_or(0) == 0
            && stats["harmless"].as_u64().unwrap_or(0) == 0)
    {
        return incomplete();
    }
    if ["failure", "timeout", "confirmed-timeout"]
        .iter()
        .any(|&k| stats[k].as_u64().is_some_and(|n| n > 0))
    {
        return ResultLine::no("Some VirusTotal engines did not finish.");
    }
    ResultLine::ok("No detections in the existing VirusTotal report.")
}
fn lookup(digest: &[u8; 32], key: &str) -> ResultLine {
    let expected = digest_string(digest);
    let unavailable = || ResultLine::no("The fingerprint lookup could not be completed.");
    let Ok(client) = reqwest::blocking::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return unavailable();
    };
    let Ok(mut auth) = reqwest::header::HeaderValue::from_str(key) else {
        return unavailable();
    };
    auth.set_sensitive(true);
    let Ok(r) = client
        .get(format!(
            "https://www.virustotal.com/api/v3/files/{expected}"
        ))
        .header("x-apikey", auth)
        .send()
    else {
        return unavailable();
    };
    let status = r.status().as_u16();
    let mut buf = Vec::new();
    if r.take(4 * 1024 * 1024).read_to_end(&mut buf).is_err() {
        return unavailable();
    }
    classify_response(status, &buf, &expected)
}

pub struct Job {
    cancel: Arc<AtomicBool>,
    local_done: Receiver<()>,
    pub result: Receiver<io::Result<Report>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        // Windows cannot remove a staging directory while the worker or ClamAV
        // has its files open. Never wait for an in-flight network lookup here.
        let _ = self.local_done.recv();
    }
}
pub fn start(
    path: PathBuf,
    name: String,
    key: Option<Weak<SessionKey>>,
    original: Option<PathBuf>,
) -> Job {
    let (tx, result) = mpsc::channel();
    let (finished, local_done) = mpsc::channel();
    let cancel = Arc::new(AtomicBool::new(false));
    let stop = cancel.clone();
    std::thread::spawn(move || {
        let staged = original.map_or(Ok(()), |src| snapshot(&src, &path, &stop));
        let result = staged
            .and_then(|_| inspect(&path, &name, &stop))
            .map(|scan| {
                let av = antivirus(&path, &stop);
                let _ = finished.send(());
                // A job queued before Forget or Reset cannot start a new lookup
                // with a key the user already removed.
                let reputation = if let Some(key) = key
                    .filter(|_| !stop.load(Ordering::SeqCst))
                    .and_then(|k| k.upgrade())
                {
                    lookup(&scan.digest, &key)
                } else {
                    ResultLine::no(VT_UNSET)
                };
                Report {
                    digest: digest_string(&scan.digest),
                    size: scan.size,
                    local: scan.local,
                    av,
                    reputation,
                }
            });
        let _ = tx.send(result);
    });
    Job {
        result,
        cancel,
        local_done,
    }
}

/// Recheck the final bytes off the browser thread. Cancelled saves remove only
/// the new file we created, even if the chosen pathname has been reassigned.
pub struct Release {
    pub result: Receiver<io::Result<()>>,
    cancel: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Release {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub fn release(path: PathBuf, destination: Option<PathBuf>, report: Report) -> Release {
    let (tx, result) = mpsc::channel();
    let cancel = Arc::new(AtomicBool::new(false));
    let stop = cancel.clone();
    let worker = std::thread::spawn(move || {
        let outcome = verify_and_release(&path, destination.as_deref(), &report, &stop);
        let _ = tx.send(outcome);
    });
    Release {
        result,
        cancel,
        worker: Some(worker),
    }
}

fn verify_and_release(
    path: &Path,
    destination: Option<&Path>,
    report: &Report,
    cancel: &AtomicBool,
) -> io::Result<()> {
    if report.level() == Level::Blocked {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let current = inspect(path, "", cancel)?;
    if current.size != report.size || digest_string(&current.digest) != report.digest {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let Some(destination) = destination else {
        return Ok(());
    };
    let mut source = open_regular(path)?;
    platform::publish(destination, |target| {
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 65536];
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::ErrorKind::Interrupted.into());
            }
            let n = source.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            target.write_all(&buf[..n])?;
        }
        if target.metadata()?.len() != report.size
            || digest_string(&hash.finalize().into()) != report.digest
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        target.sync_all()?;
        if cancel.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn matches_report(path: &Path, report: &Report) -> bool {
        verify_and_release(path, None, report, &AtomicBool::new(false)).is_ok()
    }
    fn save_verified(path: &Path, destination: &Path, report: &Report) -> io::Result<()> {
        verify_and_release(path, Some(destination), report, &AtomicBool::new(false))
    }
    fn report(path: &Path) -> Report {
        let scan = inspect(path, "example.txt", &AtomicBool::new(false)).unwrap();
        Report {
            digest: digest_string(&scan.digest),
            size: scan.size,
            local: scan.local,
            av: ResultLine::no("Test scanner unavailable"),
            reputation: ResultLine::no(VT_UNSET),
        }
    }
    #[test]
    fn fingerprint_and_release_are_bound_to_exact_bytes() {
        let t = tempfile::tempdir().unwrap();
        let a = t.path().join("item.part");
        let b = t.path().join("saved.txt");
        fs::write(&a, "abc").unwrap();
        let mut r = report(&a);
        assert_eq!(
            r.digest,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(r.level(), Level::Incomplete);
        save_verified(&a, &b, &r).unwrap();
        assert_eq!(fs::read_to_string(&b).unwrap(), "abc");
        assert!(save_verified(&a, &b, &r).is_err());
        fs::write(&a, "changed").unwrap();
        assert!(!matches_report(&a, &r));
        let c = t.path().join("another.txt");
        assert!(save_verified(&a, &c, &r).is_err());
        assert!(!c.exists());
        fs::write(&a, "abc").unwrap();
        r.av = ResultLine::flag("Detection");
        assert!(save_verified(&a, &c, &r).is_err());
        assert!(!c.exists());
    }
    #[test]
    fn attachment_and_inline_pdf_both_require_review() {
        for (mime, disposition, can_show) in [
            ("tExt/plain", "   Attachment;filename=hello.txt", true),
            ("application/PDF; version=1.2", "inline", true),
            ("application/x-pdf", "", true),
            ("application/octet-stream", "", true),
            ("unknown", "", false),
        ] {
            assert!(requires_review(mime, disposition, can_show));
        }
        assert!(!requires_review("text/html", "", true));
        assert!(!requires_review("image/png", "inline", true));
    }
    #[test]
    fn background_release_refuses_incomplete_copies_and_existing_paths() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("item");
        let target = temp.path().join("copy");
        fs::write(&source, vec![7u8; 1024 * 128]).unwrap();
        let mut r = report(&source);
        let job = release(source.clone(), Some(target.clone()), r.clone());
        job.result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(&target).unwrap(), fs::read(&source).unwrap());
        let repeated = release(source.clone(), Some(target.clone()), r.clone());
        assert_eq!(
            repeated.result.recv().unwrap().unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        r.size += 1;
        let upload = release(source.clone(), None, r.clone());
        assert_eq!(
            upload.result.recv().unwrap().unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            verify_and_release(&source, None, &r, &AtomicBool::new(true))
                .unwrap_err()
                .kind(),
            io::ErrorKind::Interrupted
        );
    }
    #[test]
    fn picker_freezes_a_private_copy_before_sharing() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink, PermissionsExt};
        let t = tempfile::tempdir().unwrap();
        let original = t.path().join("source.txt");
        let copy = t.path().join("snapshot.txt");
        fs::write(&original, "selected").unwrap();
        snapshot(&original, &copy, &AtomicBool::new(false)).unwrap();
        let r = report(&copy);
        fs::write(&original, "a later edit").unwrap();
        assert!(matches_report(&copy, &r));
        assert!(!matches_report(&original, &r));
        assert!(fs::metadata(&copy).unwrap().permissions().readonly());
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(&copy).unwrap().permissions().mode() & 0o777,
            0o400
        );
        assert!(snapshot(&original, &copy, &AtomicBool::new(false)).is_err());
        #[cfg(unix)]
        {
            let link = t.path().join("link");
            symlink(&original, &link).unwrap();
            assert!(open_regular(&link).is_err());
        }
        assert!(open_regular(t.path()).is_err());
        let staging_path = t.path().to_owned();
        // A read-only snapshot must not strand the temporary directory.
        t.close().unwrap();
        assert!(!staging_path.exists());
    }
    #[test]
    fn cancelled_snapshots_and_forget_key_do_not_start_lookups() {
        let t = tempfile::tempdir().unwrap();
        let original = t.path().join("source.txt");
        fs::write(&original, "sample").unwrap();
        assert!(snapshot(&original, &t.path().join("copy"), &AtomicBool::new(true)).is_err());
        assert!(!t.path().join("copy").exists());
        let key = Arc::new(SessionKey::new("0".repeat(64)));
        let weak = Arc::downgrade(&key);
        assert!(valid_key(&key));
        assert!(!valid_key("not a key"));
        drop(key);
        assert!(weak.upgrade().is_none());
    }
    #[test]
    fn cancelled_jobs_close_local_files_before_staging_cleanup() {
        let original = tempfile::tempdir().unwrap();
        let source = original.path().join("source");
        fs::write(&source, vec![0x42; 1024 * 1024]).unwrap();
        for _ in 0..4 {
            let staging = tempfile::tempdir().unwrap();
            let job = start(
                staging.path().join("copy"),
                "sample.txt".into(),
                None,
                Some(source.clone()),
            );
            drop(job);
            staging.close().unwrap();
        }
        let staging = tempfile::tempdir().unwrap();
        let job = start(
            staging.path().join("missing"),
            "missing.txt".into(),
            None,
            None,
        );
        assert!(job
            .result
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .is_err());
        drop(job);
        staging.close().unwrap();
    }

    #[test]
    fn desktop_launchers_and_installers_need_review_even_without_magic_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("test");
        fs::write(&file, b"fixture").unwrap();
        for ext in [
            "desktop",
            "AppImage",
            "deb",
            "rpm",
            "flatpakref",
            "MSI",
            "msix",
            "scr",
            "appinstaller",
            "reg",
        ] {
            let result = inspect(&file, &format!("sample.{ext}"), &AtomicBool::new(false)).unwrap();
            assert_eq!(result.local.level, Level::Incomplete, "{ext}");
        }
    }
    #[test]
    fn encrypted_archive_and_misleading_file_type_require_review() {
        let t = tempfile::tempdir().unwrap();
        let a = t.path().join("sample");
        for (bytes, name) in [
            (b"PK\x03\x04\x14\x00\x01".as_slice(), "example.zip"),
            (b"plain text", "example.png"),
            (b"MZ data", "thing.txt"),
        ] {
            fs::write(&a, bytes).unwrap();
            let i = inspect(&a, name, &AtomicBool::new(false)).unwrap();
            assert_eq!(i.local.level, Level::Incomplete);
        }
        assert_eq!(clean_name("../a:b\u{202e}c"), "_a_bc");
        assert_eq!(clean_name(".."), "download.bin");
        assert_eq!(clean_name("nul.txt"), "_nul.txt");
        assert_eq!(clean_name("LPT2.exe"), "_LPT2.exe");
        assert_eq!(clean_name("a?b*.txt"), "a_b_.txt");
        assert_eq!(clean_name("computer.txt"), "computer.txt");
        let long = clean_name(&("界".repeat(100) + ".command"));
        assert!(long.len() <= 200 && long.ends_with(".command"));
    }
    #[test]
    fn warns_about_photo_metadata_encryption_and_later_zip_entries() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("item");
        for (bytes, name, reason) in [
            (
                b"\xff\xd8\xff\x00Exif\0\0".as_slice(),
                "photo.jpg",
                "metadata",
            ),
            (b"\x89PNG\x0d\x0a\x1a\x0aeXIf", "image.png", "metadata"),
            (b"%PDF-1.5\ntrailer<</Encrypt", "report.pdf", "encrypted"),
            (
                b"PK\x03\x04\x00\x00\x00startPK\x03\x04\x14\x00\x01",
                "files.zip",
                "Encrypted ZIP",
            ),
        ] {
            fs::write(&source, bytes).unwrap();
            let i = inspect(&source, name, &AtomicBool::new(false)).unwrap();
            assert_eq!(i.local.level, Level::Incomplete);
            assert!(i.local.message.contains(reason));
        }
    }
    #[test]
    fn checks_beyond_the_header_and_across_read_boundaries() {
        let t = tempfile::tempdir().unwrap();
        let a = t.path().join("sample.pdf");
        let mut bytes = b"%PDF-1.4".to_vec();
        bytes.resize(65536 + 32 - 3, b' ');
        bytes.extend_from_slice(b"/EmbeddedFile");
        fs::write(&a, bytes).unwrap();
        let result = inspect(&a, "test.pdf", &AtomicBool::new(false)).unwrap();
        assert_eq!(result.local.level, Level::Incomplete);
        assert!(inspect(&a, "test.pdf", &AtomicBool::new(true)).is_err());
    }
    #[test]
    fn missing_unmatched_and_positive_reports_are_never_clean() {
        for code in [204, 302, 401, 403, 404, 429, 500] {
            assert_eq!(
                classify_response(code, b"", "test").level,
                Level::Incomplete
            );
        }
        let data = |bad| {
            serde_json::to_vec(&serde_json::json!({"data":{"id":"test","attributes":{"last_analysis_stats":{"malicious":bad,"suspicious":0,"undetected":18}}}})).unwrap()
        };
        assert_eq!(
            classify_response(200, &data(0), "other").level,
            Level::Incomplete
        );
        assert_eq!(
            classify_response(200, &data(1), "test").level,
            Level::Blocked
        );
        assert_eq!(
            classify_response(200, &data(0), "test").level,
            Level::Checked
        );
        assert_eq!(
            classify_response(200, b"{}", "test").level,
            Level::Incomplete
        );
        for (stats, expected) in [
            (serde_json::json!({"malicious":1}), Level::Blocked),
            (serde_json::json!({"suspicious":2}), Level::Blocked),
            (serde_json::json!({"undetected":2}), Level::Incomplete),
            (
                serde_json::json!({"malicious":0,"suspicious":0,"timeout":1,"harmless":40}),
                Level::Incomplete,
            ),
            (
                serde_json::json!({"malicious":0,"suspicious":0,"undetected":u64::MAX,"harmless":1}),
                Level::Checked,
            ),
        ] {
            let bytes = serde_json::to_vec(&serde_json::json!({"data":{"id":"test","attributes":{"last_analysis_stats":stats}}})).unwrap();
            assert_eq!(classify_response(200, &bytes, "test").level, expected);
        }
    }
}
