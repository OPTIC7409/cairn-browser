mod layout;
#[cfg(target_os = "macos")]
mod mac;
mod policy;
mod scan;
mod session;

#[cfg(target_os = "macos")]
fn main() {
    mac::run();
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("Cairn needs macOS 15 or later.");
    std::process::exit(1);
}
