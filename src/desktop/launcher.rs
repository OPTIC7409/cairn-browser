//! Start a dedicated Gecko application with a fresh, unregistered profile.
//! Firefox loads Cairn's chrome directly. It needs neither an extension nor
//! changes to a system Firefox installation.
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;

const APP: &str = "firefox/application.ini";
const CHROME: &str = "firefox/content/window.xhtml";

fn application(base: &Path) -> Option<PathBuf> {
    let ini = base.join(APP);
    (ini.is_file() && base.join(CHROME).is_file()).then_some(ini)
}

#[cfg(target_os = "macos")]
fn bundle_resources(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    if !bin.ends_with("Contents/MacOS") {
        return None;
    }
    Some(bin.parent()?.join("Resources"))
}

#[cfg(all(target_os = "macos", feature = "appkit", feature = "desktop-host"))]
pub fn is_packaged() -> bool {
    env::current_exe()
        .ok()
        .and_then(|exe| bundle_resources(&exe))
        .is_some()
}

fn app_path(exe: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    if let Some(resources) = bundle_resources(exe) {
        // A damaged desktop bundle must report its missing files. Do not
        // silently launch a different engine or read fallback chrome.
        return application(&resources);
    }
    let bin = exe.parent()?;
    if let Some(path) = application(bin) {
        return Some(path);
    }
    // Also support a developer's cargo run after packaging. Never search
    // the working directory for privileged chrome or a browser executable.
    if bin.ends_with("target/debug") || bin.ends_with("target/release") {
        let dist = bin.parent()?.parent()?.join("dist");
        #[cfg(target_os = "macos")]
        if let Some(path) = application(&dist.join("Cairn Firefox.app/Contents/Resources")) {
            return Some(path);
        }
        return application(&dist.join("Cairn"));
    }
    None
}

#[cfg(target_os = "linux")]
fn candidates() -> Vec<PathBuf> {
    [
        "/usr/lib/firefox/firefox",
        "/usr/lib64/firefox/firefox",
        "/usr/lib/firefox-esr/firefox-esr",
        "/usr/lib64/firefox-esr/firefox-esr",
        "/opt/firefox/firefox",
        "/opt/firefox-esr/firefox",
        "/usr/local/lib/firefox/firefox",
        "/usr/bin/firefox-esr",
        "/usr/bin/firefox",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect()
}

#[cfg(target_os = "windows")]
fn candidates() -> Vec<PathBuf> {
    [
        "ProgramW6432",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
    ]
    .into_iter()
    .filter_map(env::var_os)
    .map(|d| PathBuf::from(d).join(r"Mozilla Firefox\firefox.exe"))
    .collect()
}

#[cfg(target_os = "macos")]
fn candidates() -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("/Applications")];
    if let Some(home) = env::var_os("HOME") {
        dirs.push(PathBuf::from(home).join("Applications"));
    }
    dirs.into_iter()
        .flat_map(|dir| {
            [
                "Firefox.app",
                "Firefox ESR.app",
                "Firefox Developer Edition.app",
            ]
            .map(|name| dir.join(name).join("Contents/MacOS/firefox"))
        })
        .collect()
}

fn executable(path: PathBuf) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let path = if path.extension().is_some_and(|e| e == "app") {
        path.join("Contents/MacOS/firefox")
    } else {
        path
    };
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    #[cfg(target_os = "windows")]
    if !path.extension()?.to_str()?.eq_ignore_ascii_case("exe") {
        return None;
    }
    #[cfg(unix)]
    let path = {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata().ok()?.permissions().mode() & 0o111 == 0 {
            return None;
        }
        // Firefox locates XUL relative to the actual executable.
        path.canonicalize().ok()?
    };
    // Do not send privileged application arguments to a desktop shim (for
    // example a Snap redirect). Require the runtime's real installation.
    let dir = path.parent()?;
    #[cfg(target_os = "macos")]
    let dir = dir.parent()?.join("Resources");
    dir.join("omni.ja").is_file().then_some(path)
}

fn firefox() -> Option<PathBuf> {
    if let Some(path) = env::var_os("CAIRN_FIREFOX") {
        return executable(path.into());
    }
    candidates().into_iter().find_map(executable)
}

fn session() -> io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("cairn-session-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    // Resolve a relative TMPDIR once. Firefox and its helper processes can
    // use a different working directory from the launcher.
    let temp = builder.tempdir_in(std::path::absolute(env::temp_dir())?)?;
    for folder in ["profile", "tmp", "app-data", "local-data"] {
        fs::create_dir(temp.path().join(folder))?;
    }
    Ok(temp)
}

fn command(engine: &Path, ini: &Path, core: &Path, root: &Path) -> Command {
    let mut cmd = Command::new(engine);
    // -app must be first. Newer Firefox strips the historic -no-remote
    // argument and honors -new-instance. On Windows the launcher process
    // must wait for the actual browser before we can remove the profile.
    cmd.arg("-app")
        .arg(ini)
        .args([
            "-new-instance",
            "-no-remote",
            "-wait-for-browser",
            "-profile",
        ])
        .arg(root.join("profile"));
    for name in [
        "XUL_APP_FILE",
        "XRE_PROFILE_PATH",
        "XRE_PROFILE_LOCAL_PATH",
        "XRE_PROFILE_NAME",
        "XRE_PROFILE_FD",
        "SELECTABLE_PROFILE_RESET_PATH",
        "SELECTABLE_PROFILE_RESET_STORE_ID",
        "MOZ_PROFILE",
        "MOZ_APP_LAUNCHER",
        "MOZ_DISABLE_CONTENT_SANDBOX",
    ] {
        cmd.env_remove(name);
    }
    // Keep the profile registry and platform-local cache inside the same
    // temporary root. Leave HOME and the system's file picker locations alone.
    cmd.env("CAIRN_CORE_PATH", core)
        .env("MOZ_APP_DATA", root.join("app-data"))
        .env("MOZ_LOCAL_APP_DATA", root.join("local-data"));
    for name in ["TMP", "TEMP", "TMPDIR"] {
        cmd.env(name, root.join("tmp"));
    }
    cmd
}

fn run() -> Result<(), &'static str> {
    let core = env::current_exe().map_err(|_| "Could not locate the Cairn executable.")?;
    let ini = app_path(&core).ok_or("Missing Cairn application files. Run node scripts/build-desktop.mjs and keep the resulting folder together.")?;
    let engine = firefox()
        .ok_or("Install desktop Firefox or set CAIRN_FIREFOX to its absolute executable path.")?;
    if engine == core {
        return Err("CAIRN_FIREFOX must point to Firefox.");
    }
    let temp = session().map_err(|_| "Could not create a temporary browser profile.")?;
    let status = command(&engine, &ini, &core, temp.path()).status();
    if temp.close().is_err() {
        return Err("Cairn could not completely remove the temporary profile.");
    }
    if status.is_ok_and(|s| s.success()) {
        Ok(())
    } else {
        Err("Firefox could not run Cairn. Check your desktop Firefox installation and CAIRN_FIREFOX.")
    }
}

pub fn launch() -> bool {
    if let Err(reason) = run() {
        eprintln!("{reason}");
        return false;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[cfg(target_os = "macos")]
    #[test]
    fn a_desktop_bundle_uses_only_its_resources_directory() {
        let tree = tempfile::tempdir().unwrap();
        let contents = tree.path().join("Browser.app/Contents");
        let exe = contents.join("MacOS/Cairn");
        let real = contents.join("Resources");
        assert_eq!(bundle_resources(&exe), Some(real.clone()));
        for dir in [contents.join("MacOS"), real.clone()] {
            assert!(app_path(&exe).is_none());
            fs::create_dir_all(dir.join("firefox/content")).unwrap();
            fs::write(dir.join(APP), "[App]").unwrap();
            fs::write(dir.join(CHROME), "<window/>").unwrap();
        }
        assert_eq!(app_path(&exe), Some(real.join(APP)));
    }

    #[test]
    fn application_is_resolved_relative_to_the_binary() {
        let tree = tempfile::tempdir().unwrap();
        let root = tree.path();
        let bin = root.join("Cairn");
        assert!(app_path(&bin).is_none());
        fs::create_dir_all(root.join("firefox/content")).unwrap();
        fs::write(root.join(APP), "[App]").unwrap();
        assert!(app_path(&bin).is_none());
        fs::write(root.join(CHROME), "<window/>").unwrap();
        assert_eq!(app_path(&bin), Some(root.join(APP)));
        assert!(executable(PathBuf::from("firefox")).is_none());
    }

    #[test]
    fn an_executable_without_runtime_files_is_not_firefox() {
        let tree = tempfile::tempdir().unwrap();
        #[cfg(target_os = "macos")]
        let (bin, resources) = {
            let contents = tree.path().join("Firefox.app/Contents");
            (contents.join("MacOS"), contents.join("Resources"))
        };
        #[cfg(not(target_os = "macos"))]
        let (bin, resources) = (tree.path().to_owned(), tree.path().to_owned());
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&resources).unwrap();
        let stub = bin.join(if cfg!(windows) {
            "firefox.exe"
        } else {
            "firefox"
        });
        fs::write(&stub, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(executable(stub.clone()).is_none());
        fs::write(resources.join("omni.ja"), "").unwrap();
        assert!(executable(stub).is_some());
        #[cfg(target_os = "macos")]
        assert!(executable(tree.path().join("Firefox.app")).is_some());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_accepts_executables_and_rejects_command_shims() {
        let tree = tempfile::tempdir().unwrap();
        let root = tree.path();
        fs::write(root.join("omni.ja"), "").unwrap();
        for name in ["firefox", "firefox.bat", "firefox.cmd", "firefox.ps1"] {
            let path = root.join(name);
            fs::write(&path, "").unwrap();
            assert!(executable(path).is_none());
        }
        let path = root.join("firefox.ExE");
        fs::write(&path, "").unwrap();
        assert_eq!(executable(path.clone()), Some(path));
    }

    #[test]
    fn development_launcher_uses_only_a_corresponding_build_tree() {
        let tree = tempfile::tempdir().unwrap();
        let root = tree.path();
        let output = root.join("dist/Cairn");
        fs::create_dir_all(output.join("firefox/content")).unwrap();
        fs::write(output.join(APP), "[App]").unwrap();
        fs::write(output.join(CHROME), "<window/>").unwrap();
        for mode in ["debug", "release"] {
            let bin = root.join("target").join(mode).join("cairn");
            assert_eq!(app_path(&bin), Some(output.join(APP)));
        }
        assert!(app_path(&root.join("other/release/cairn")).is_none());
    }

    #[test]
    fn process_owns_a_unique_profile_until_shutdown() {
        let first = session().unwrap();
        let other = session().unwrap();
        let root = first.path().to_owned();
        assert_ne!(root, other.path());
        assert!(root.join("profile").is_dir() && root.join("tmp").is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(root.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
        let exe = root.join("test core");
        let ini = root.join("test app.ini");
        let cmd = command(Path::new("firefox"), &ini, &exe, &root);
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args[0], "-app");
        assert_eq!(args[1], ini);
        assert!(args.contains(&OsStr::new("-new-instance")));
        assert!(args.contains(&OsStr::new("-wait-for-browser")));
        assert_eq!(args[args.len() - 2], "-profile");
        assert_eq!(args[args.len() - 1], root.join("profile"));
        let vars: std::collections::HashMap<_, _> = cmd.get_envs().collect();
        assert_eq!(vars[OsStr::new("CAIRN_CORE_PATH")], Some(exe.as_os_str()));
        assert_eq!(vars[OsStr::new("XUL_APP_FILE")], None);
        assert_eq!(vars[OsStr::new("XRE_PROFILE_PATH")], None);
        for (key, folder) in [
            ("MOZ_APP_DATA", "app-data"),
            ("MOZ_LOCAL_APP_DATA", "local-data"),
            ("TMPDIR", "tmp"),
        ] {
            assert_eq!(vars[OsStr::new(key)], Some(root.join(folder).as_os_str()));
            assert!(root.join(folder).is_dir());
        }
        first.close().unwrap();
        assert!(!root.exists() && other.path().is_dir());
    }
}
