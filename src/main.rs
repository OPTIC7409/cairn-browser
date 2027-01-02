#[cfg(any(
    target_os = "windows",
    target_os = "linux",
    feature = "desktop-host",
    test
))]
mod desktop;
mod layout;
#[cfg(all(target_os = "macos", feature = "appkit"))]
mod mac;
mod policy;
mod scan;
mod session;

fn main() {
    #[cfg(any(
        target_os = "windows",
        target_os = "linux",
        feature = "desktop-host",
        test
    ))]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--desktop-core")) {
        if desktop::serve().is_err() {
            eprintln!("Cairn's desktop connection closed unexpectedly.");
            std::process::exit(1);
        }
        return;
    }

    // Only a developer build with both engines needs a runtime choice.
    #[cfg(all(target_os = "macos", feature = "appkit"))]
    {
        #[cfg(feature = "desktop-host")]
        if desktop::is_packaged()
            || std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--firefox"))
        {
            if !desktop::launch() {
                std::process::exit(1);
            }
            return;
        }
        mac::run();
    }
    #[cfg(any(
        target_os = "windows",
        target_os = "linux",
        all(target_os = "macos", feature = "desktop-host", not(feature = "appkit"))
    ))]
    if !desktop::launch() {
        std::process::exit(1);
    }
    #[cfg(all(
        target_os = "macos",
        not(any(feature = "appkit", feature = "desktop-host"))
    ))]
    compile_error!("Choose the desktop-host or appkit feature on macOS.");
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    compile_error!("Cairn supports Linux, Windows and macOS.");
}
