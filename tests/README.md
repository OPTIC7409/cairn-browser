# Cairn smoke checks

## Firefox desktop

Use the [platform build instructions](../docs/build-firefox.md) to install a current desktop Firefox and the compiler tools. From the project root run

```sh
node scripts/build-desktop.mjs --verify --smoke
```

`--verify` checks Rust formatting, runs Clippy and the Rust and UI tests, then builds the native launcher. The [desktop tests](desktop/) check the compiled controller through its pipes, exercise the file picker and download lifecycle with test doubles and start a temporary executable to verify profile cleanup after success and failure.

`--smoke` copies the application into a temporary folder and adds [the Gecko test entry point](desktop/gecko-integration.js) only there. It runs Firefox headlessly and offline with no account, personal data or API key. Synthetic HTTPS responses use reserved `.invalid` names. The fixtures explicitly deliver Gecko’s response notification because its in-memory responses skip the normal network observer.

| Group | What must happen |
| --- | --- |
| Shell | The isolated local UI renders, tabs split, the privacy panel runs and a reset succeeds. |
| Browsing | A test cookie and local storage are shared between ordinary views, absent from isolated and reset views. A link click reaches the browser actor and waits for a decision. |
| Policy | Private remote views use site isolation. Strict mode stops scripts, a grant allows one same-origin resource, and response restrictions remain in force. |
| Uploads | The native picker can be acquired, delegated and restored. Automated checks do not select a personal file. |
| Downloads | Both a synthetic attachment and an inline PDF response reach the stream saver, hash review and discard flow. |

Check the installed browser manually after an engine update. Drag the native window title bar, drag tabs into split view, resize a dock, and export a layout containing only panel settings. Verify **Ctrl+L** or **⌘L** returns to the address field. Test cancellation with a disposable local document. A passing offline suite does not establish compatibility with live sign-ins, native file dialogs or each Firefox release.

## Optional Mac WebKit build

Use a dedicated preview build for destructive session tests. Both preview variants use a separate bundle identifier from the main app. Quit the preview before rebuilding it. Do not test with accounts, personal files or API keys.

```sh
./scripts/build-app.sh --test-pages
open "dist/Cairn Preview.app"
```

The test build simulates `https://cairn-fixture.invalid/` with [a local page](fixtures/local.html) that has no form and cannot make resource requests. Type the complete URL including the trailing slash. The simulated route is absent from production. The window's accessibility title reports its frame in macOS points.

### Window and workspace

1. Drag the empty space between the new-tab button and the layout controls. The frame origin should change. Double-click the same area to zoom and again to restore. Drag a tab across another tab. The tabs should exchange order with the window stationary.
2. Drag one of two tabs into the page area. Drop on either half to split. Drag the divider to a recognizable ratio and check its accessibility value. Use the arrow keys and double-click to test adjustment and reset.
3. Press ⇧⌘L, drag the tabs and session panel left, and dock site controls and files on the right. Adjust a dock width. Drag the window again with the vertical tabs visible. The window should move without changing panel order.
4. Save a new layout file. Verify it contains only `version`, `left`, `right`, `left_width`, `right_width`, `split_percent` and `split`. Press ⇧⌘K, then ⇧⌘L and load that file. The dock arrangement and split return with two blank tabs.
5. For a narrow window, check that opening the inspector always leaves the address bar and inspector unobstructed. Closing the inspector restores temporarily hidden docks.

### Browsing and session state

1. Type `intranet` without pressing Return. Confirm the DuckDuckGo preview. Replace it with the fixture URL and verify the HTTPS origin before Return.
2. The page says **Scripts blocked**. In site controls, enable **Website scripts**. After the reload, click **Write test marker**. A new everyday tab at the same URL reads the marker. A new isolated tab initially says **No marker**, even though the site has permission to run scripts.
3. Use **Review a different origin**. The prompt should show the exact destination `https://example.org/path?id=1#info` with one tracking parameter removed. Choose **Stay here**. The existing page remains. **Move within this page** changes only the fragment.
4. Choose **Revoke**. Every matching tab returns to script blocking. Enable scripts again and confirm storage in the original everyday tab was preserved across a permission change.
5. Run **… → Check tab isolation** twice and expect five passing checks each time. Verify Reset clears origin grants, starts a new store and discards unsaved layout changes. Quit and relaunch the preview. A new session also starts without the test marker or grants.

### Files

1. Generate an innocuous sample in the working tree, such as `printf 'Cairn test' > target/cairn-picker-sample.txt` in a fresh build directory. Check the contents and size of the sample.
2. In the local test page only, allow scripts and pick the sample. While the review is pending the page must report **No file received**. Test Cancel first. Choose it again and inspect the reported hash and length. In the absence of antivirus or a session key the report must state which checks were incomplete.
3. Release the sample only to this offline test page. Confirm it displays the same name and byte count. Repeat but navigate away or close the originating tab before release. The upload should be cancelled.
4. For a network smoke check, open a known harmless public PDF. Verify a review appears before rendering. Save under a new name, then compare the reported fingerprint with `shasum -a 256` and examine the quarantine attribute with `xattr -p com.apple.quarantine`. Discard a second download.
5. Check **Set key** opens a secure native prompt and cancel it. Unit tests use synthetic VirusTotal responses. No live API key is needed for these checks.

Run `./scripts/verify.sh` after building the main app to check the package, lint the Rust and exercise the Rust and UI tests. The automated suite does not drive these Mac window gestures.
