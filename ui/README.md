# Cairn UI

Cairn's component library is a local fork of the [shadcn/ui](https://ui.shadcn.com/docs) Base Nova conventions. The starting point is the [Base Nova button](https://ui.shadcn.com/r/styles/base-nova/button.json), with [Base UI](https://base-ui.com/react/overview/quick-start) behavior, local component sources, variant classes and semantic Tailwind tokens. The project keeps a copy of shadcn 4.16.1's state variants and MIT notice in `src/components/ui/upstream/`. No registry, font, icon or theme service runs in the browser.

## Design brief

Keep the landscape and the compact mountain mark. The page, current address and next action should be easy to find. Browser controls should sit quietly beside sites all day. Skip the clock, promotional copy, decorative status chips, metrics, repeated permission labels and floating action cards.

| Foundation | Choice |
| --- | --- |
| Surface hierarchy | Graphite canvas #17191c, raised surface #202327, input #141618, one-pixel neutral borders |
| Text | System font, 12 px captions, 13 px controls, 15 px dialog headings, 40 px start-page identity |
| Accent | Pale sea glass for selection and focus, amber for exceptions, vermilion for destructive actions |
| Spacing | 4 px baseline, 8 px groups, 12 px inner margins, 16 px panel gutters |
| Shape | 5 px controls, 7 px fields, 11 px dialogs, square flush docks |
| Motion | Short state changes only, disabled for reduced motion |

## Composition

1. A 38 px tab strip holds tabs, the plus action, split view and layout controls. Firefox uses the native title bar. The optional AppKit build reserves room for the window buttons. The 42 px navigation row holds page actions, address, site controls, files and the browser menu.
2. The start page keeps the generated landscape behind a modest wordmark and one focused field. A quiet isolated-tab action shares its footprint with the typing preview.
3. Docks, split pages and the find bar use the same geometry in Rust and the local interface. The layout editor exposes positions and sizes without saving them automatically.
4. A right-side inspector keeps the active page visible for site permissions, menu commands and file reports. A focused dialog pauses the view for a cross-origin link or a session reset.
5. The host handles file pickers, save locations and API key entry. The local controls only see whether a key is set. Shortcuts adapt to the platform.

## Extending it

Use the generic controls in `src/components/ui` for interaction and accessibility. Compose them into browser controls in `src/components/cairn`, then connect them to typed state in `src/app`. Define colors and dimensions once in `src/styles/tokens.css`. Keep website titles, addresses and filenames as text. Do not add remote assets, analytics, storage, or inline event attributes.

Run `npm ci --ignore-scripts`, `npm run typecheck`, `npm test` and `npm run build` here. The [desktop build](../scripts/build-desktop.mjs) packages the bundled shell in Firefox’s application directory. The optional AppKit build embeds it in the Rust binary. Rebuild the app after changing the interface.
