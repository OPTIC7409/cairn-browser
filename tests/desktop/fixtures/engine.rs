//! Temporary stand-in for Firefox. The packaging test builds this file
//! outside the application and invokes it through the real Cairn launcher.
use std::{env, ffi::OsStr, fs, path::PathBuf};

fn path(key: &str) -> PathBuf {
    PathBuf::from(env::var_os(key).unwrap())
}

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    assert_eq!(args.len(), 7);
    assert_eq!(args[0], "-app");
    let ini = PathBuf::from(&args[1]);
    assert!(ini.is_absolute());
    assert_eq!(
        ini.canonicalize().unwrap(),
        path("TEST_APP_INI").canonicalize().unwrap()
    );
    assert_eq!(args[2], "-new-instance");
    assert_eq!(args[3], "-no-remote");
    assert_eq!(args[4], "-wait-for-browser");
    assert_eq!(args[5], "-profile");
    let profile = PathBuf::from(&args[6]);
    let root = profile.parent().unwrap();
    assert!(profile.is_absolute() && profile.ends_with("profile"));
    assert_eq!(
        root.parent().unwrap().canonicalize().unwrap(),
        path("TEST_TMP").canonicalize().unwrap()
    );
    let name = root.file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with("cairn-session-"));
    assert_eq!(
        path("CAIRN_CORE_PATH").canonicalize().unwrap(),
        path("CAIRN_PACKAGED_EXE").canonicalize().unwrap()
    );
    for key in [
        "XUL_APP_FILE",
        "XRE_PROFILE_PATH",
        "XRE_PROFILE_LOCAL_PATH",
        "XRE_PROFILE_NAME",
    ] {
        assert!(env::var_os(key).is_none());
    }
    for (variable, dir) in [
        ("MOZ_APP_DATA", "app-data"),
        ("MOZ_LOCAL_APP_DATA", "local-data"),
        ("TMPDIR", "tmp"),
        ("TMP", "tmp"),
        ("TEMP", "tmp"),
    ] {
        assert_eq!(path(variable), root.join(dir));
    }
    for dir in ["profile", "tmp", "app-data", "local-data"] {
        let child = root.join(dir);
        assert!(fs::read_dir(&child).unwrap().next().is_none());
        fs::write(child.join("test-file"), b"test").unwrap();
    }
    fs::write(path("TEST_RESULT"), name).unwrap();
    if env::var_os("TEST_FAILURE").as_deref() == Some(OsStr::new("yes")) {
        std::process::exit(29);
    }
}
