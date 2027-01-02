# Building Cairn with Firefox

Cairn runs its own browser window using an installed desktop Firefox runtime. Rust starts [Firefox’s `-app` entry point](https://github.com/mozilla-firefox/firefox/blob/main/browser/app/nsBrowserApp.cpp#L186-L204) with Cairn’s [application manifest](../firefox/application.ini) and a fresh profile. The packaged interface, native controller and window scripts travel together. Firefox supplies Gecko and the JavaScript engine.

This is an experimental integration. The manifest allows Gecko 140 and later. Mozilla’s internal desktop APIs can change between versions. Use a current, supported Firefox or Firefox ESR installation and keep it updated separately. The launcher needs the actual Firefox executable because `-app` must be its first argument.

On Apple silicon, a disposable copy of the packaged launcher passed the offline Gecko checks with Playwright’s customized Firefox 146.0.1. The session directory was empty after exit. A second launcher test used a temporary stand-in to exercise startup failures. Compatibility with stock Mozilla releases and native Linux and Windows runs still needs verification. Use `--smoke` below to test a particular installation.

## Before building

- Install [rustup](https://rustup.rs/), [Node.js](https://nodejs.org/en/download/) 22 or later with npm, and a [desktop Firefox build](https://www.firefox.com/en-US/download/all/).
- Use the platform compiler and libraries listed below. Run all build commands from the repository root. The first build needs network access for Rust and npm dependencies.
- The source tree pins Rust 1.90. Run `rustup component add rustfmt clippy` inside the repository before using `--verify`.
- Keep the entire output folder or app bundle together. Build on each target operating system. The package uses the local Rust target and does not bundle Firefox.

## Linux

Use a native [Firefox package or Mozilla tarball](https://support.mozilla.org/en-US/kb/manually-install-firefox-linux). [Mozilla’s Linux requirements](https://www.firefox.com/en-US/firefox/system-requirements/) include GTK+ 3.14, GLib 2.42 and X.Org 1.0 or later. For Mozilla binaries, check the glibc and libstdc++ minimums for your CPU, especially on ARM64. Distribution packages can have different dependencies.

To build Cairn, install the C build tools, pkg-config and [OpenSSL development files](https://docs.rs/openssl/latest/openssl/). On Debian or Ubuntu, use

```sh
sudo apt-get install build-essential pkg-config libssl-dev
node scripts/build-desktop.mjs --verify
./dist/Cairn/Cairn
```

The launcher checks standard Firefox and ESR paths in `/usr/lib`, `/usr/lib64`, `/opt`, `/usr/local/lib` and `/usr/bin`. Snap and Flatpak wrapper commands do not meet the launcher's requirement for a nearby `omni.ja`. To select a separate installation, supply the absolute path of its executable.

```sh
CAIRN_FIREFOX="$HOME/opt/firefox/firefox" ./dist/Cairn/Cairn
```

## Windows

Mozilla lists [Windows 10 or later](https://www.firefox.com/en-US/firefox/system-requirements/) for current Firefox releases. Use the [desktop installer](https://support.mozilla.org/en-US/kb/how-install-firefox-windows) and [Visual Studio Build Tools with Desktop development with C++](https://rust-lang.github.io/rustup/installation/windows-msvc.html), including the Windows SDK. Use the MSVC Rust toolchain. Open PowerShell in the repository and run

```powershell
node scripts/build-desktop.mjs --verify
& ".\dist\Cairn\Cairn.exe"
```

The launcher checks the standard `Mozilla Firefox` directory in Program Files and the local application data folder. To select another installation for the current terminal, set an absolute path.

```powershell
$env:CAIRN_FIREFOX = "C:\Tools\Firefox\firefox.exe"
& ".\dist\Cairn\Cairn.exe"
```

## macOS

The [Cairn bundle](../scripts/Info.plist) requires macOS 15 or later. Install Xcode Command Line Tools and [Firefox in Applications](https://support.mozilla.org/en-US/kb/how-download-and-install-firefox-mac). The Firefox build is separate from [the optional WebKit build](../scripts/build-app.sh).

```sh
node scripts/build-desktop.mjs --verify
open "dist/Cairn Firefox.app"
```

Cairn checks the system and per-user Applications folders for Firefox, Firefox ESR and Firefox Developer Edition. To try another Firefox bundle, use its absolute path and start the launcher directly so it inherits the override.

```sh
CAIRN_FIREFOX="/Applications/Firefox.app" "dist/Cairn Firefox.app/Contents/MacOS/Cairn"
```

This local build has an ad hoc signature. The launcher starts an external Firefox process. Its security boundaries differ from the native App Sandbox build.

## Verify the build

`node scripts/build-desktop.mjs` packages the application. With `--verify` it also checks formatting, runs Clippy and the Rust, UI and desktop tests, and exercises the packaged Rust controller through its pipes. A temporary test executable stands in for Firefox to check launch arguments and profile cleanup on successful and failed starts.

To test your installed Firefox runtime too, run

```sh
node scripts/build-desktop.mjs --verify --smoke
```

The `--smoke` option launches a headless, offline copy in a separate temporary folder. Only this copy includes test scripts. It checks the interface, navigation, request policy, uploads and downloads. All five groups must report back and the browser must exit cleanly within 60 seconds. It needs no sign-in, personal files or API key. The build keeps the previous package if the check fails.

After launching, try the address preview before pressing Enter, open a second tab, toggle split view and resize the window. Open an isolated tab and reset the session. Check that a fresh session starts with one empty tab and standard layout. Use only disposable test data while evaluating the browser.

## Troubleshooting

- **Firefox cannot be located.** `CAIRN_FIREFOX` must be an absolute executable path, or a Firefox app bundle on macOS. The launcher checks for the runtime’s `omni.ja` file. A shortcut, launcher shim or path to a profile is insufficient.
- **Missing application files.** Rebuild from the repository root. On Windows and Linux the `firefox/` folder must sit next to the Cairn executable. On macOS it lives in `Contents/Resources/`.
- **The browser exits during startup.** Run the launcher from a terminal to see the error. Check the runtime version, executable and temporary directory permissions. Keep Firefox’s security settings enabled.
- **Rebuilding fails on Windows.** Close the previously built Cairn application before replacing its executable.

## Session boundaries

The launcher creates a unique temporary profile, points Gecko’s application data and temporary files into the same session directory, and starts a new browser instance. On Windows it asks Firefox’s launcher to wait for the browser process before cleanup. Cairn does not install an extension or edit the normal Firefox profile. It removes its session directory when the runtime exits normally. Crashes, forced termination, operating system records and files saved deliberately can leave data behind. See [security and privacy](../SECURITY.md).
