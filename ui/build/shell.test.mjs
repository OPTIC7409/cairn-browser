import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

// Test the same components and pure state transitions both hosts import.
// Resolve React once for the renderer and the compiled components.
async function components() {
  const dir = await mkdtemp(join(process.cwd(), ".test-"))
  try {
    const outfile = join(dir, "test.cjs")
    await build({
      stdin: {
        contents: `
          export { App } from "./src/app/app"
          export * from "./src/lib/layout"
          export * from "./src/lib/bridge"
        `,
        resolveDir: process.cwd(),
        loader: "tsx",
      },
      bundle: true,
      format: "cjs",
      packages: "external",
      platform: "node",
      outfile,
      tsconfig: "tsconfig.json",
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
const { App, movePanel, positionOf, resized, predict, forgetPreview, acceptPreview } = await components()
const layout = {
  version: 1,
  left: [],
  right: [],
  left_width: 216,
  right_width: 222,
  split_percent: 50,
  split: false,
}
const geometry = {
  top: 80,
  left: 0,
  right: 0,
  first: 1210,
  second: 0,
  divider: 0,
  pane_bar: 0,
  inspector: 0,
  height: 730,
}
const tab = { id: 1, isolated: false, home: true, ready: false, title: "New tab", origin: null, error: null }
const initial = {
  tabs: [tab],
  id: 1,
  isolated: false,
  home: true,
  url: "",
  origin: "",
  error: null,
  rules: "ready",
  loading: false,
  progress: 0,
  back: false,
  forward: false,
  zoom: 100,
  finding: false,
  panel: null,
  layout,
  geometry,
  pair: null,
  editing: false,
  dragging: false,
  scripts: false,
  assets: false,
  assetsReady: true,
  permissions: {},
  activity: [],
  review: null,
  files: { enabled: false, current: null },
}
const render = (props = {}, extra = {}) =>
  renderToStaticMarkup(createElement(App, { s: { ...initial, ...props }, again: () => {}, ...extra }))
const text = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
const showFile = (current) => render({ panel: "downloads", files: { enabled: false, current } })
const file = { id: 5, name: "sample.pdf", origin: "https://docs.example", phase: "review", upload: false }
const line = { level: "checked", message: "Complete" }
const report = { local: line, av: line, reputation: line, size: 9, digest: "f".repeat(64) }

test("new tabs keep the contour landscape, search and isolated-tab action without a clock or chips", () => {
  const html = render()
  assert.match(html, /<canvas[^>]*data-slot="landscape"/)
  assert.match(html, /id="search"/)
  assert.match(html, /id="address"/)
  assert.match(text(html), /Open isolated tab/)
  assert.doesNotMatch(text(html), /clock|session|private browsing|\d\d:\d\d|strict mode/i)
  assert.match(html, /class="strip-space"/)
  const isolated = render({ isolated: true, tabs: [{ ...tab, isolated: true, title: "Isolated tab" }] })
  assert.match(text(isolated), /Isolated tab/)
  assert.doesNotMatch(text(isolated), /Open isolated tab/)
})

test("both location inputs wait for the native rules", () => {
  for (const rules of ["starting", "failed"]) {
    const html = render({ rules })
    const inputs = html.match(/<input[^>]*>/g)
    assert.equal(inputs.length, 2)
    assert.ok(inputs.every((element) => element.includes("disabled")))
    if (rules === "failed") assert.match(text(html), /Browsing is unavailable/)
  }
})

test("only the most recent typing preview can update the field", () => {
  const seen = [],
    out = []
  const original = globalThis.window
  try {
    globalThis.window = {
      webkit: { messageHandlers: { cairn: { postMessage: (s) => out.push(JSON.parse(s)) } } },
    }
    predict("intranet", (s) => seen.push(s))
    predict("example.com", (s) => seen.push(s))
    acceptPreview(out[0][2], "older")
    acceptPreview(out[1][2], "current")
    forgetPreview()
    acceptPreview(out[1][2], "after blur")
    assert.deepEqual(seen, ["current"])
    assert.deepEqual(
      out.map((m) => m[0]),
      ["preview", "preview"],
    )
  } finally {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  }
})

test("the desktop bridge uses Ctrl shortcuts and transports only action tuples", () => {
  const old = globalThis.window
  const messages = []
  try {
    globalThis.window = { cairnDesktop: { postMessage: (s) => messages.push(JSON.parse(s)) } }
    const html = render({ panel: "shortcuts" })
    assert.match(html, /Ctrl\+Shift\+T/)
    assert.match(html, /Ctrl\+L/)
    assert.doesNotMatch(html, /⌘|your Mac|WebKit/)
    assert.match(render({ panel: "menu" }), /Ctrl\+Shift\+L/)
    predict("example.org", () => {})
    assert.deepEqual(messages[0].slice(0, 2), ["preview", "example.org"])
    forgetPreview()
  } finally {
    if (old === undefined) delete globalThis.window
    else globalThis.window = old
  }
  assert.match(render({ panel: "shortcuts" }), /⇧⌘T/)
})

test("page titles and file names render as text", () => {
  const name = '<img src="data:,">'
  const html = render({
    tabs: [{ ...tab, title: name }],
    panel: "downloads",
    files: { enabled: false, current: { ...file, name, phase: "scanning" } },
  })
  assert.doesNotMatch(html, /<img[ >]/)
  assert.ok(html.split("&lt;img").length >= 3)
})

test("file actions appear only after review and never allow a flagged file", () => {
  for (const phase of ["receiving", "scanning", "releasing", "error"]) {
    assert.doesNotMatch(text(showFile({ ...file, phase })), /Save anyway|Save…|Share anyway|Check again/)
  }
  const blocked = text(showFile({ ...file, report, level: "blocked" }))
  assert.match(blocked, /Release blocked/)
  assert.match(blocked, /Discard/)
  assert.doesNotMatch(blocked, /Save anyway|Save…|Share anyway|Check again/)
  const warn = { ...file, report, level: "incomplete" }
  assert.match(text(showFile(warn)), /Some checks are incomplete.*Local antivirus.*VirusTotal.*Save anyway/)
  assert.match(text(showFile({ ...warn, upload: true })), /Share with https:\/\/docs.example.*Share anyway/)
  assert.match(text(showFile({ ...file, report, level: "checked" })), /No detections reported.*Save…/)
})

test("empty and active site panels explain temporary permissions", () => {
  const html = render({ panel: "protections" })
  assert.match(text(html), /Open a page to allow a temporary exception/)
  const origin = "https://docs.example:8443"
  const custom = render({
    panel: "protections",
    home: false,
    url: origin,
    origin,
    scripts: true,
    permissions: { [origin]: { scripts: true, assets: false } },
  })
  assert.match(text(custom), /Scripts can run on this site/)
  assert.match(text(custom), /Allowed until reset or quit.*docs.example:8443.*Revoke/)
  assert.match(custom, /aria-checked="true"/)
})

test("privacy check never displays a pass for pending or failed runs", () => {
  const check = (result) => text(render({ panel: "check" }, { result }))
  assert.doesNotMatch(check(""), /passed/)
  assert.doesNotMatch(check("Check failed"), /passed/)
  assert.match(check("passed"), /All five checks passed/)
})

test("a panel belongs to a single dock and can be moved, reordered or hidden", () => {
  const start = { ...layout, left: ["site", "tabs"], right: ["downloads"], split: true }
  const moved = movePanel(start, "tabs", "right", "downloads")
  assert.deepEqual(start.left, ["site", "tabs"])
  assert.deepEqual(moved.left, ["site"])
  assert.deepEqual(moved.right, ["tabs", "downloads"])
  assert.equal(positionOf(moved, "tabs"), "right")
  assert.deepEqual(movePanel(moved, "downloads", "right", "tabs").right, ["downloads", "tabs"])
  assert.equal(positionOf(movePanel(moved, "tabs", "off"), "tabs"), "off")
  assert.equal(moved.split, true)
})

test("dock and divider values agree with Rust's layout limits", () => {
  assert.equal(resized(layout, "left", 0).left_width, 162)
  assert.equal(resized(layout, "right", 900).right_width, 360)
  assert.equal(resized(layout, "split", 4).split_percent, 25)
  assert.equal(resized(layout, "split", 99).split_percent, 75)
  assert.equal(resized(layout, "split", 56.9).split_percent, 57)
  assert.equal(layout.split_percent, 50)
})

test("built shell has one integrity-bound script, no external resources and bundled licenses", async () => {
  const html = await readFile("generated/shell.html", "utf8")
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 1)
  const hash = createHash("sha256").update(scripts[0][1]).digest("base64")
  assert.ok(html.includes("script-src 'sha256-" + hash + "'"))
  assert.ok(html.includes("connect-src 'none'"))
  assert.ok(html.includes("default-src 'none'"))
  const head = html.slice(0, html.indexOf("<script>"))
  assert.doesNotMatch(head, /<link|<iframe|<script src|@import|url\(\s*['"]?https?:/i)
  assert.doesNotMatch(scripts[0][1], /cairn-fixture\.invalid|setItem\(\s*["']cairn/)
  const notices = await readFile("generated/THIRD-PARTY-NOTICES.txt", "utf8")
  for (const dependency of ["shadcn/ui", "@base-ui/react", "react-dom", "lucide-react", "tailwindcss"])
    assert.ok(notices.includes(dependency))
})
