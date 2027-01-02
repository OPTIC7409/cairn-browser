# Cairn

![Cairn's mountain mark over the contour lines from the new tab page](docs/cairn.svg)

I built Cairn as a personal browser project. I wanted to sign in to a web app once, use it across several tabs, and start fresh the next time I opened the browser. When I want to see the same page signed out, I open an isolated tab beside it.

**Cairn uses Rust and Firefox’s Gecko engine.** The launcher starts an installed copy of desktop Firefox with Cairn’s own window, interface and temporary profile. Rust manages tabs, navigation decisions, site permissions, layout and file review. The browser controls come from [Cairn UI](ui/README.md), a local fork of shadcn/ui components.

[Build instructions](docs/build-firefox.md) · [Using Cairn](docs/guide.md) · [Keyboard shortcuts](docs/guide.md#keyboard-reference) · [Privacy boundaries](docs/guide.md#privacy-boundaries) · [Tests](tests/README.md)

## Build and run

Install [desktop Firefox](https://www.firefox.com/en-US/download/all/), Rust via [rustup](https://rustup.rs/), Node.js 22 or later, npm and the [build tools for your operating system](docs/build-firefox.md#before-building). Run these commands in the project root on the target OS.

```sh
rustup component add rustfmt clippy
node scripts/build-desktop.mjs --verify --smoke
```

| Target | Start Cairn | Runtime status |
| --- | --- | --- |
| [Linux](docs/build-firefox.md#linux) | `./dist/Cairn/Cairn` | Native run pending |
| [Windows](docs/build-firefox.md#windows) | `.\dist\Cairn\Cairn.exe` | Native run pending |
| [macOS](docs/build-firefox.md#macos) | `open "dist/Cairn Firefox.app"` | Packaged launcher tested offline on Apple silicon with Playwright’s Firefox 146.0.1 |

The build produces a local application for the current system. Keep the whole output folder together. The launcher uses Firefox’s [desktop application entry point](https://github.com/mozilla-firefox/firefox/blob/main/browser/app/nsBrowserApp.cpp#L186-L204). Its internal interfaces can change. The smoke test runs the installed engine against disposable pages before replacing the previous build. Test your Firefox version before relying on it.

## Everyday use

- **Sign-ins.** Ordinary tabs share a temporary Firefox storage context. Each isolated tab gets its own. Press **Ctrl+Shift+T** or **⇧⌘T** to open one.
- **Site controls.** Scripts and third-party resources start blocked. The shield shows recent decisions. Grant an exception for one HTTPS origin across tabs, revoke it at any time, or let it expire on reset or quit.
- **Navigation.** Both address fields preview a search locally. An ordinary cross-origin link click pauses for review and shows the cleaned destination. Redirects, forms and scripts can still change where you land.
- **Files.** Review attachments, top-level PDF responses and files selected for upload. Cairn reads the bytes locally, tries ClamAV and can look up an existing VirusTotal report by SHA-256 with a session key. [What leaves the device](docs/guide.md#downloads-and-uploads)
- **Layout.** Drag tabs, dock panels or split a view. Save the arrangement as JSON and load it manually. Each session starts with defaults.

> This is an experimental browser with no independent security audit. Websites see your network address. A temporary profile cannot erase saved files, OS records or server logs. File checks cannot guarantee safety. Keep Firefox updated and reserve sensitive accounts for a browser with an established security update process.

## Inside the project

| Component | Source |
| --- | --- |
| Rust launcher and controller | [Launcher](src/desktop/launcher.rs) · [Session state and pipe](src/desktop/mod.rs) |
| Firefox integration | [Window](firefox/content/window.js) · [Remote views](firefox/content/pages.js) · [Request policy](firefox/content/policy.js) |
| Addresses and permissions | [Input](src/policy.rs) · [Session rules](src/session.rs) · [Navigation](src/desktop/navigation.rs) |
| File review | [Download stream](firefox/content/downloads.js) · [Upload picker](firefox/content/uploads.js) · [Checks](src/scan.rs) |
| Layout and interface | [Layout model](src/layout.rs) · [Workspace](ui/src/components/cairn/workspace.tsx) · [Third-party notices](ui/generated/THIRD-PARTY-NOTICES.txt) |

## Optional Mac build

The original [AppKit and WebKit browser](src/mac/) remains available on macOS 15 or later. Run `./scripts/build-app.sh` and `./scripts/verify.sh` to build and check `dist/Cairn.app`. This separate app uses Apple’s App Sandbox. The default Firefox launcher has its own [session and process boundaries](docs/build-firefox.md#session-boundaries).
