# Using Cairn

After [building the app](../README.md#build-on-macos), open `dist/Cairn.app`. Drag the empty part of the tab strip beside **+** to move the window. Double-click it to zoom or restore. Drag a tab itself to reorder it.

## A first session

- **Open an address or search.** Both fields show the intended destination locally as you type. A plain word such as `intranet` previews a DuckDuckGo search. Return sends a search to DuckDuckGo's HTML endpoint. Enter `https://intranet` to visit a single-label host directly. Start with `? ` to explicitly search for text that looks like a URL. Cairn has no network suggestions.
- **Sign in across everyday tabs.** Ordinary tabs share a [nonpersistent WebKit store](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent%28%29) until reset or quit. Closing one ordinary tab leaves shared cookies available to the rest of the session. **Open isolated tab** starts a separate temporary store. Two such tabs do not share their website storage with one another.
- **Let a site run scripts.** Use the shield beside the address bar. [Website JavaScript](https://developer.apple.com/documentation/webkit/wkwebpagepreferences/allowscontentjavascript) and third-party resources start blocked. Turn on only what the page needs. Site controls explain the defaults, list recent blocking decisions the app can observe, and let you revoke a grant. They cannot count every request WebKit discarded.
- **Understand the scope.** Each exception covers the exact HTTPS origin, including a non-default port, across ordinary and isolated tabs until reset or quit. Changing it reloads all matching pages using GET. It can lose form edits and page history. The website stores survive this reload. If you enable third-party resources, Cairn retains the third-party cookie rules.
- **Review a link.** When WebKit reports an ordinary cross-origin link click, Cairn pauses and shows the cleaned destination and the source origin. Stay put, follow the link or open a separate tab. Links from an isolated tab stay isolated. Forms, redirects, script-driven navigation, history and background requests do not all produce this prompt. Check the address again after redirects.
- **Finish.** Quit with **⌘Q** or use **… → Reset session**. **⇧⌘K resets immediately** without asking. Reset closes pages, clears permissions, pending file reviews, the VirusTotal key and layout changes, then opens one blank everyday tab. There is no undo, automatic session restore or saved preference profile.

## Arrange your workspace

Press **⇧⌘L** to customize the layout. Drag **Tabs**, **Site controls**, **Files** or **Session** to either edge. Drag panel headings to reorder them. Return tabs to the top, or hide another panel, by dragging to the middle. Clicking an editor control cycles through its available positions.

Drag a tab into the left or right half of the page, or press **⇧⌘D**, to put two pages side by side. Drag the divider or a dock edge to resize, or use the arrow keys on a focused divider. Double-click a divider to restore its default size. The side inspector can temporarily hide a dock to leave space for a website. Closing it restores the dock.

Choose **Save layout** to write a small JSON file. **Load** restores its panel order, widths, split setting and split ratio. A split layout loaded with only one tab starts a second blank tab. Export never includes addresses, page titles, sign-ins, grants or keys. The versioned reader rejects unknown fields, duplicates and files over 4 KiB. Cairn does not reopen this file automatically.

## Downloads and uploads

Open **⇧⌘J** for the file panel. It handles one review at a time.

1. Cairn stages downloads, including top-level PDF and attachment responses, in a private temporary directory. An upload picker makes a read-only copy of one selected regular file. The requesting page receives no file until you approve sharing. Dragged files and ordinary file/image paste into web pages are blocked.
2. Cairn reads the entire staged file, computes SHA-256 and checks common file signatures, misleading extensions, executable formats, some encrypted or active documents and some photo metadata. This basic inspection cannot unpack every format or certify a file as safe. A location warning does not remove the metadata.
3. Cairn tries [ClamAV](https://docs.clamav.net/manual/Usage/Scanning.html) when an installed `clamscan` and its signature database are accessible to the sandbox. It checks standard Homebrew and local install locations. The app does not install or update antivirus software. Absence, scan limits, timeout or sandbox restrictions leave the check incomplete.
4. **Optional VirusTotal.** Choose **Set key** and enter your API key into the native secure field for this session. The UI never receives the key. Cairn automatically requests an [existing report by SHA-256](https://docs.virustotal.com/reference/file-info) for each new download and selected upload. Use **Check again** for an earlier review. VirusTotal receives your API key, IP and the file fingerprint. A hash can identify a known file. Cairn never submits the file contents, file name or source URL to VirusTotal. Missing reports, API errors and [usage limits](https://docs.virustotal.com/reference/public-vs-premium-api) are shown as incomplete. **Forget key** stops new lookups. A request already in flight cannot be recalled.
5. A positive detection blocks release. If a complete file has incomplete checks, the panel explains why and lets you decide whether to save or share it anyway. Interrupted, unreadable or changed files are withheld. Cairn rechecks the bytes before release and checks the upload recipient again. Downloads require a new destination and never open automatically.

These checks apply to the browser's file-transfer paths. Page resources and text entered into a site are outside this review. Saved files and exported layouts remain where you put them. Temporary copies need disk space and a crash can leave remnants.

## Keyboard reference

| Keys | Action |
| --- | --- |
| ⌘L | Select address bar |
| ⌘T / ⇧⌘T / ⌘W | New everyday tab / open isolated tab / close tab |
| ⇧⌘[ / ⇧⌘] | Previous / next tab |
| ⌘[ / ⌘] | Back / forward |
| ⌘R / ⌘. | Reload / stop |
| ⌘F | Find on page, then Return or Shift–Return |
| ⌘= / ⌘− / ⌘0 | Zoom in / out / actual size |
| ⇧⌘H | Clear current tab and go home |
| ⇧⌘D / ⇧⌘L | Split view / customize layout |
| ⌘, / ⇧⌘J | Site controls / downloads and uploads |
| ⌘/ | Keyboard shortcuts |
| ⇧⌘K | Immediately discard the session |
| ⌘Q | Quit Cairn |

## Privacy boundaries

Cairn upgrades typed HTTP addresses to HTTPS. It declines ordinary HTTP page links, URLs with credentials, non-web schemes and destinations requiring separate networks such as .onion and .i2p. It strips known campaign and click identifiers from submitted addresses and activated GET links. Approved cross-origin link clicks start fresh requests without copying the old page's request headers.

The two local [WebKit content rule lists](https://webkit.org/blog/3476/content-blockers-first-look/) cover HTTP, unencrypted WebSockets, FTP, pings and third-party HTTPS and WSS requests. Browsing waits for strict rules to compile. Embedded frames and automatic new windows are blocked. The app denies camera, microphone and motion requests through WebKit's delegates. Sites relying on embedded sign-in, popups, multi-file uploads or third-party resources may have compatibility issues.

Only the local shell's main frame has the Rust message bridge. Website views use separate content controllers. The shell's content security policy allows one hash-bound script and blocks network connections. Cairn has no telemetry, synced profiles, bookmark service or disk-based history database.

The app cannot erase records held by websites, search providers, DNS services, your network or macOS. Clipboard contents, file-picker history, system logs, caches, swap, crash reports and compiled content rules may persist. Browser fingerprinting and first-party tracking remain possible. Reset and quit do not perform secure disk erasure.
