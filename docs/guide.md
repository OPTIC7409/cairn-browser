# Using Cairn

[Build and run Cairn](build-firefox.md) on your operating system. Drag the native title bar to move the window. Drag a tab to reorder it. On Linux and Windows, use Ctrl where a Mac shortcut shows ⌘.

## A first session

- **Open an address or search.** The address and start-page fields preview the destination locally. A plain word such as `intranet` previews a DuckDuckGo search. Enter sends the search to DuckDuckGo’s HTML endpoint. Type `https://intranet` to visit that host directly, or start with `? ` to search for text that resembles an address. Cairn makes no network requests for suggestions.
- **Share a sign-in.** Normal tabs share one private Firefox storage context for the session. Closing one tab leaves its cookies available to the others. Choose **Open isolated tab** to start with a separate context. Each isolated tab has its own cookies and local storage. This does not change your network address or make accounts unlinkable.
- **Let a site run scripts.** Select the shield beside the address. Website scripts and third-party resources start blocked. Enable only what you need. The panel lists recent decisions the browser observed. Firefox can block other requests before the panel sees them.
- **Check the scope.** Each exception covers one HTTPS origin, including a non-default port, across ordinary and isolated tabs until revoked, reset or quit. Changes reload matching views with a GET request. This can lose form edits and page history. The website storage context stays the same. Allowing third-party resources keeps third-party cookie restrictions in place.
- **Review a link.** An ordinary cross-origin link click pauses before opening. Check the source and cleaned destination, stay put, continue or choose a new tab. Links from an isolated tab stay isolated. Forms, redirects, script-driven navigation, history and background requests can behave differently. Check the address after a redirect.
- **Finish.** Close the browser window to quit or use **… → Reset session** to keep browsing. **Ctrl+Shift+K** or **⇧⌘K** resets immediately without confirmation. It closes views, clears grants, pending file reviews, the VirusTotal key and layout changes, then opens one blank everyday tab. There is no undo or automatic session restore.

## Arrange your workspace

Press **Ctrl+Shift+L** or **⇧⌘L**. Drag **Tabs**, **Site controls**, **Files** or **Session** to either edge. Drag panel headings to reorder them. Return tabs to the top or hide another panel by dragging it to the middle. Clicking an editor control cycles through positions.

Drag a tab into one half of the page or press **Ctrl+Shift+D** or **⇧⌘D** to split the view. Drag the divider or a dock edge to resize. Arrow keys adjust a focused divider. Double-click a divider to restore its default size. Opening the inspector can temporarily hide a dock to leave room for the site.

Choose **Save layout** to write a small JSON file. **Load** restores its panel order, widths, split setting and ratio. A split layout loaded with only one tab opens a second blank tab. The export excludes addresses, page titles, sign-ins, grants and keys. The reader rejects unknown fields, duplicates and files larger than 4 KiB. Cairn never reloads a layout automatically.

## Downloads and uploads

Open the file panel with **Ctrl+Shift+J** or **⇧⌘J**. It handles one review at a time.

1. Cairn stages top-level downloads, including attachments and PDF responses, in a private temporary directory. Firefox hands off the original response. Partial responses are refused. For an upload, the picker accepts one regular file and Cairn makes a private snapshot. The page waits for your decision. File drops and ordinary file paste into pages are blocked.
2. Cairn reads the whole staged file, calculates SHA-256 and checks common signatures, misleading extensions, executable formats, some encrypted or active documents and some photo metadata. The checks cannot unpack every format or remove location metadata.
3. Cairn tries [ClamAV](https://docs.clamav.net/manual/Usage/Scanning.html) if it finds `clamscan` in a [supported installation directory](../src/scan/platform.rs) and can use the signature database. The browser does not install or update antivirus software. Absence, limits, timeout and access restrictions leave this check incomplete.
4. **Optional VirusTotal lookup.** Choose **Set key** to enter an API key in a password prompt for this session. The page and the local interface never receive the key. Cairn requests an [existing report by SHA-256](https://docs.virustotal.com/reference/file-info) for each new download and selected upload. Choose **Check again** for an earlier review. VirusTotal receives your API key, network address and the fingerprint, which can identify a known file. Cairn sends no file contents, name or source URL to VirusTotal. Missing reports, API errors and [usage limits](https://docs.virustotal.com/reference/public-vs-premium-api) show as incomplete. **Forget key** stops new lookups. A request already in flight cannot be recalled.
5. A positive detection blocks release. If a complete file has incomplete checks, the panel explains why and lets you decide whether to save or share it. Cairn withholds interrupted, unreadable or changed files. It verifies the bytes again before release and checks the upload recipient. Downloads require a new destination and never open automatically. On Windows the destination must support a `Zone.Identifier` stream for Mark of the Web.

The file review covers the browser’s download and picker paths. In-page resources, JavaScript-generated data, requests sent by sites and text you enter are outside this review. Saved files and exported layouts remain where you put them. Temporary copies need disk space and a crash can leave remnants.

## Keyboard reference

| Linux and Windows | macOS | Action |
| --- | --- | --- |
| Ctrl+L | ⌘L | Select address bar |
| Ctrl+T / Ctrl+Shift+T / Ctrl+W | ⌘T / ⇧⌘T / ⌘W | New everyday tab / isolated tab / close tab |
| Ctrl+Shift+[ / Ctrl+Shift+] | ⇧⌘[ / ⇧⌘] | Previous / next tab |
| Ctrl+[ / Ctrl+] | ⌘[ / ⌘] | Back / forward |
| Ctrl+R / Ctrl+. | ⌘R / ⌘. | Reload / stop |
| Ctrl+F | ⌘F | Find on page, then Enter or Shift+Enter |
| Ctrl+= / Ctrl+− / Ctrl+0 | ⌘= / ⌘− / ⌘0 | Zoom in / out / actual size |
| Ctrl+Shift+H | ⇧⌘H | Clear current tab and go home |
| Ctrl+Shift+D / Ctrl+Shift+L | ⇧⌘D / ⇧⌘L | Split view / customize layout |
| Ctrl+, / Ctrl+Shift+J | ⌘, / ⇧⌘J | Site controls / downloads and uploads |
| Ctrl+/ | ⌘/ | Keyboard shortcuts |
| Ctrl+Shift+K | ⇧⌘K | Immediately discard the session |
| Close window | ⌘Q | Quit Cairn |

## Privacy boundaries

Cairn upgrades typed HTTP addresses to HTTPS. It declines HTTP page links, URLs with credentials, non-web schemes and addresses requiring separate networks such as .onion and .i2p. It strips known campaign and click identifiers from submitted addresses and activated GET links. Approved cross-origin link clicks start fresh requests.

The [Gecko policy](../firefox/content/policy.js) checks requests and adds a separate content security policy to page responses. Embedded frames, workers, scripted popups and background reports are restricted. Camera, microphone, geolocation and WebRTC are disabled in the [application preferences](../firefox/defaults/preferences/cairn.js). Some sign-in providers and apps require embedded frames, popups, workers or multiple file selections. Allowing site scripts cannot enable every web feature.

The privileged Firefox window starts Rust through private pipes. The sandboxed browser controls receive a dedicated message port. Website processes use separate handlers for links and focus. The original [Mac WebKit build](../src/mac/) uses native views, nonpersistent website stores and compiled content rules instead.

Sites, search providers, DNS services and the network can retain records. System logs, file-picker history, clipboard data, caches, swap and crash reports may persist. Browser fingerprinting and first-party tracking remain possible. Reset gives the new session a different storage identity. A normal quit removes the temporary profile. Neither operation performs secure disk erasure.
