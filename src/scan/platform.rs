//! File opening and publication rules shared by all browser hosts.
use super::{File, OpenOptions, Path};
use std::io;
#[cfg(target_os = "macos")]
use std::os::unix::fs::MetadataExt;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
#[cfg(any(windows, test))]
use std::path::{Component, Prefix};

pub(crate) fn open_regular(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    {
        check_path(path)?;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        const FILE_SHARE_READ: u32 = 1;
        options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    #[cfg(windows)]
    {
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
    }
    if !meta.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

// Require an absolute drive-letter path. Exclude device namespaces, UNC paths,
// alternate streams and names that Win32 would silently normalize.
#[cfg(any(windows, test))]
fn check_path(path: &Path) -> io::Result<()> {
    let mut components = path.components();
    match components.next() {
        Some(Component::Prefix(prefix)) if valid_windows_path(prefix.kind(), components) => Ok(()),
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}

// Windows performs the parsing. Keep the policy over the resulting components
// testable without emulating Win32 path parsing on Unix.
#[cfg(any(windows, test))]
fn valid_windows_path<'a>(
    prefix: Prefix<'_>,
    components: impl Iterator<Item = Component<'a>>,
) -> bool {
    let mut parts = components.peekable();
    matches!(prefix, Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        && matches!(parts.next(), Some(Component::RootDir))
        && parts.peek().is_some()
        && parts.all(|c| match c {
            Component::Normal(name) => name.to_str().is_some_and(valid_windows_name),
            _ => false,
        })
}

#[cfg(any(windows, test))]
fn valid_windows_name(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| crate::policy::unsafe_char(c) || forbidden(c))
        && !reserved(name)
}

pub(super) fn forbidden(c: char) -> bool {
    matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
}

pub(super) fn reserved(value: &str) -> bool {
    let stem = value
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|rest| {
            matches!(
                rest,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

pub(super) fn create_copy(destination: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o400);
    #[cfg(windows)]
    {
        check_path(destination)?;
        options.share_mode(0);
    }
    options.open(destination)
}

// The macOS App Sandbox grants access to the selected target only. Creating a
// sibling in the same folder may be denied even when saving the target is allowed.
#[cfg(target_os = "macos")]
pub(super) fn publish(
    destination: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let mut target = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(destination)?;
    let result = write(&mut target);
    if result.is_err() {
        if let (Ok(owned), Ok(named)) = (target.metadata(), destination.symlink_metadata()) {
            if owned.dev() == named.dev() && owned.ino() == named.ino() {
                let _ = std::fs::remove_file(destination);
            }
        }
    }
    result
}

#[cfg(any(target_os = "linux", windows))]
pub(super) use staged_publish as publish;

// Keep a partial or failed download out of the destination. Using the same
// directory keeps the final no-clobber operation on a single filesystem.
#[cfg(any(target_os = "linux", windows, test))]
pub(super) fn staged_publish(
    destination: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    #[cfg(windows)]
    check_path(destination)?;
    let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    write(temp.as_file_mut())?;
    #[cfg(windows)]
    mark_download(temp.path())?;
    temp.persist_noclobber(destination)
        .map_err(|err| err.error)?;
    Ok(())
}

#[cfg(any(windows, test))]
fn mark_download(path: &Path) -> io::Result<()> {
    use std::io::Write;
    // Apply Mark of the Web before making the final filename visible.
    // A volume without alternate data streams cannot safely publish this copy.
    let mut zone = path.as_os_str().to_owned();
    zone.push(":Zone.Identifier");
    let mut mark = OpenOptions::new().write(true).create_new(true).open(zone)?;
    mark.write_all(b"[ZoneTransfer]\r\nZoneId=3\r\n")?;
    mark.sync_all()
}

#[cfg(windows)]
pub(super) const CLAM: &[&str] = &[
    r"C:\Program Files\ClamAV\clamscan.exe",
    r"C:\Program Files (x86)\ClamAV\clamscan.exe",
    r"C:\Program Files\ClamAV\bin\clamscan.exe",
    r"C:\Program Files (x86)\ClamAV\bin\clamscan.exe",
];
#[cfg(target_os = "linux")]
pub(super) const CLAM: &[&str] = &[
    "/usr/bin/clamscan",
    "/usr/local/bin/clamscan",
    "/usr/local/clamav/bin/clamscan",
    "/opt/clamav/bin/clamscan",
];
#[cfg(target_os = "macos")]
pub(super) const CLAM: &[&str] = &[
    "/opt/homebrew/bin/clamscan",
    "/usr/local/bin/clamscan",
    "/usr/local/clamav/bin/clamscan",
];

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write};

    #[test]
    fn only_rooted_windows_drive_paths_with_regular_names_are_allowed() {
        use std::ffi::OsStr;
        use Component::{Normal, ParentDir, RootDir};
        assert!(check_path(Path::new("relative")).is_err());
        assert!(check_path(Path::new("/missing-drive")).is_err());
        let file = Normal(OsStr::new("文書.pdf"));
        let folder = Normal(OsStr::new("Documents"));
        let path = [RootDir, folder, file];
        for prefix in [Prefix::Disk(b'C'), Prefix::VerbatimDisk(b'D')] {
            assert!(valid_windows_path(prefix, path.into_iter()));
            assert!(!valid_windows_path(prefix, [RootDir].into_iter()));
            assert!(!valid_windows_path(prefix, [folder, file].into_iter()));
            assert!(!valid_windows_path(
                prefix,
                [RootDir, ParentDir, file].into_iter()
            ));
            for invalid in ["NUL", "name:other", "con.txt", "trailing."] {
                let bad = Normal(OsStr::new(invalid));
                assert!(!valid_windows_path(
                    prefix,
                    [RootDir, bad, file].into_iter()
                ));
            }
        }
        let host = OsStr::new("server.invalid");
        let share = OsStr::new("share");
        for prefix in [
            Prefix::UNC(host, share),
            Prefix::VerbatimUNC(host, share),
            Prefix::DeviceNS(OsStr::new("NUL")),
            Prefix::Verbatim(OsStr::new("volume")),
        ] {
            assert!(!valid_windows_path(prefix, path.into_iter()));
        }
    }

    #[test]
    fn zone_marker_is_create_only_and_preserves_file_bytes() {
        // Unix treats the colon as a literal filename character. This checks
        // the marker payload everywhere. The Windows-only test below also
        // checks that the alternate stream follows an actual publication.
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.pdf");
        fs::write(&file, b"original data").unwrap();
        mark_download(&file).unwrap();
        assert!(mark_download(&file).is_err());
        assert_eq!(fs::read(file).unwrap(), b"original data");
        assert_eq!(
            fs::read(dir.path().join("report.pdf:Zone.Identifier")).unwrap(),
            b"[ZoneTransfer]\r\nZoneId=3\r\n"
        );
    }

    #[test]
    fn suggested_names_can_be_used_as_windows_components() {
        for invalid in [
            "",
            ".",
            "..",
            "AUX",
            "lpt3.txt",
            "COM¹.dll",
            "Lpt².abc.def",
            "ConIn$",
            "con .txt",
            "one:two",
            "note.",
            "photo.jpg ",
            "one/two",
            r"sub\file",
            "bad\u{202e}txt",
            "a\u{0}b",
        ] {
            assert!(!valid_windows_name(invalid), "{invalid:?}");
            assert!(valid_windows_name(&crate::scan::clean_name(invalid)));
        }
        for name in [
            "compute",
            "COM10",
            "CONtent.txt",
            ".config",
            "report.2026.txt",
            "文書.pdf",
        ] {
            assert!(valid_windows_name(name));
            assert_eq!(crate::scan::clean_name(name), name.trim_start_matches('.'));
        }
    }

    #[test]
    fn staged_save_never_exposes_incomplete_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("target.txt");
        let error = staged_publish(&file, |out| {
            out.write_all(b"incomplete")?;
            assert!(!file.exists());
            Err(io::ErrorKind::Interrupted.into())
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);

        staged_publish(&file, |out| {
            out.write_all(b"finished")?;
            assert!(!file.exists());
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"finished");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(file).unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn newly_occupied_destination_wins_over_pending_save() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.txt");
        let error = staged_publish(&file, |out| {
            out.write_all(b"pending")?;
            fs::write(&file, b"existing")
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&file).unwrap(), b"existing");
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn interrupted_save_leaves_a_replacement_alone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.txt");
        let error = publish(&file, |_| {
            fs::remove_file(&file)?;
            fs::write(&file, b"replacement")?;
            Err(io::ErrorKind::Interrupted.into())
        })
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Interrupted);
        assert_eq!(fs::read(file).unwrap(), b"replacement");
    }

    #[cfg(windows)]
    #[test]
    fn path_rules_and_zone_follow_the_download() {
        for name in [
            r"\\example.invalid\share\x",
            r"\\?\UNC\example.invalid\share\x",
            r"C:\temp\report.txt:other",
            r"\\.\NUL",
            r"C:\temp\com1.txt",
            r"C:relative",
            r"C:\temp\..\file",
            r"C:\named .\report.txt",
        ] {
            assert!(check_path(Path::new(name)).is_err());
        }
        for name in [r"C:\temp\report.txt", r"\\?\C:\temp\文書.pdf"] {
            check_path(Path::new(name)).unwrap();
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("new.txt");
        publish(&file, |out| out.write_all(b"checked")).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"checked");
        let mut zone = file.into_os_string();
        zone.push(":Zone.Identifier");
        assert_eq!(fs::read(zone).unwrap(), b"[ZoneTransfer]\r\nZoneId=3\r\n");
    }
}
