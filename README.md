# Cairn

![Cairn's mountain mark over the contour lines from the new tab page](docs/cairn.svg)

I built Cairn as a personal project because I wanted to sign in to a web app once, use it across several tabs, and start fresh the next time I opened the browser. Sometimes I also want to see the same page signed out. In Cairn, that takes one shortcut, **⇧⌘T**.

Cairn is an experimental **macOS browser written in Rust**. It uses AppKit for the window and system dialogs, WebKit for websites, and a local [shadcn-based component library](ui/README.md) for the browser controls.

[Using Cairn](docs/guide.md) · [Keyboard shortcuts](docs/guide.md#keyboard-reference) · [Privacy boundaries](docs/guide.md#privacy-boundaries) · [Testing](tests/README.md)

## How it works

- **Everyday tabs** share a temporary WebKit store until reset or quit. Each **isolated tab** gets a separate store. Open the same site in a split view to compare both sessions.
- **Site controls** start with scripts and third-party resources blocked. Grant an exception for one HTTPS origin across tabs, then revoke it at any time. The grant expires when the session ends.
- **Navigation** previews searches before submission and pauses ordinary cross-origin link clicks for review. Redirects and scripted navigation can still change the destination.
- **File review** stages downloads and selected uploads before release. It checks file signatures and SHA-256 locally, tries ClamAV when available, and shows incomplete results. An optional VirusTotal lookup sends the fingerprint using a key supplied for the session. [What leaves the Mac](docs/guide.md#downloads-and-uploads)
- **Workspace controls** let you drag tabs, dock panels and resize a split view. Save a layout as JSON to reuse it. Cairn does not restore it automatically.

> Cairn has not had an independent security audit. Sites still see your network address. Saved files and system records can outlast a session. File checks cannot guarantee that a file is safe.

## Build on macOS

Use macOS 15 or later with Xcode Command Line Tools, rustup, Node.js 22 or later and npm. The repository pins Rust 1.90 and includes both dependency lockfiles. From the repository root, run

```sh
rustup component add rustfmt clippy
(cd ui && npm ci --ignore-scripts --no-audit --no-fund)
./scripts/build-app.sh
./scripts/verify.sh
open dist/Cairn.app
```

The build embeds the local interface, copies the icon and notices, and signs the bundle locally with the hardened runtime and App Sandbox. The app allows outbound networking and access to user-selected files. Running a raw Cargo binary skips the bundle's sandbox entitlements. This development build has no Developer ID signature, notarization or automatic updater.

## Try the isolation check

Choose **… → Check tab isolation** in the browser. Four disposable WebKit views check temporary storage, script blocking, shared cookies and local storage, isolated storage and separation from the browser controls. No account or API key is needed.

For a separate preview, build with `./scripts/build-app.sh --preview`. The `--test-pages` variant includes a simulated website for [manual smoke tests](tests/README.md). The normal app excludes that route.

## Inside the project

| Component | Where to start |
| --- | --- |
| AppKit window and WebKit views | [Native browser](src/mac/) · [Window dragging](src/mac/titlebar.rs) |
| Addresses, link review and permission lifetime | [Navigation](src/policy.rs) · [Session](src/session.rs) |
| Downloads and uploads | [Native file handling](src/mac/files.rs) · [File checks](src/scan.rs) |
| Docks, split view and exported layouts | [Layout model](src/layout.rs) · [Workspace](ui/src/components/cairn/workspace.tsx) |
| Interface and embedded assets | [Cairn UI](ui/README.md) · [Shell build](ui/build/shell.mjs) · [Third-party notices](ui/generated/THIRD-PARTY-NOTICES.txt) |
