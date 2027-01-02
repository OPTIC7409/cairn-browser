const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const { test } = require("node:test")
const path = require.resolve("../../firefox/content/policy.js")
const { origin, decide, csp, needsReview } = require(path)
const site = "https://news.example"
const other = "https://images.example"

test("only canonical HTTPS origins receive site grants", () => {
  assert.equal(origin("HTTPS://News.EXAMPLE:443/page"), site)
  assert.equal(origin("https://NEWS.example:7443/q?x=1"), site + ":7443")
  assert.equal(origin("wss://news.example/updates", true), site)
  for (const uri of [
    "file:///private/fixture",
    "http://news.example",
    "wss://news.example",
    "data:,hello",
    "https://news.example\\page",
    "https:///news.example",
    "https://x.i2p.",
    "https://x.ONION./",
    "https://account@news.example",
    "https://news.example/\u202e",
    "https://news.example/\u008f",
    "https://x.example/" + "a".repeat(16384),
    "https://x.example/" + "é".repeat(8192),
  ])
    assert.equal(origin(uri), null)
})

test("script and resource exceptions are independent, exact and revocable", () => {
  const grants = {}
  const allowed = (url, kind, source = site) => !decide(url, kind, source, grants).reason
  assert.ok(allowed(site, "document"))
  assert.ok(allowed(site + "/style.css", "resource"))
  assert.ok(!allowed(site + "/a.js", "script"))
  assert.ok(!allowed(other, "resource"))
  assert.ok(!allowed(other, "resource", "about:blank"))
  grants[site] = { scripts: true, assets: false }
  assert.ok(allowed(site, "script"))
  assert.ok(!allowed(other, "script"))
  assert.ok(allowed("wss://news.example/live", "socket"))
  assert.ok(!allowed(site + ":7443", "script", site + ":7443"))
  grants[site] = { scripts: false, assets: true }
  assert.ok(allowed(other, "resource"))
  assert.ok(!allowed(other, "script"))
  assert.ok(!allowed("wss://news.example/live", "socket"))
  grants[site].scripts = true
  assert.ok(allowed(other, "script"))
  assert.ok(decide(other, "script", site, grants).third)
  for (const kind of ["frame", "ping", "download", "socket"]) assert.ok(!allowed(other, kind))
  delete grants[site]
  assert.ok(!allowed(site, "script"))
  grants[site] = { scripts: "true", assets: 1 }
  assert.ok(!allowed(site, "script"))
  assert.ok(!allowed(other, "resource"))
})

test("document policies keep frames and workers out even with exceptions", () => {
  for (const scripts of [false, true])
    for (const assets of [false, true]) {
      const policy = csp({ scripts, assets })
      assert.match(policy, /worker-src 'none'/)
      assert.match(policy, /frame-src 'none'/)
      assert.match(policy, /object-src 'none'/)
      assert.equal(policy.includes("script-src 'none'"), !scripts)
      assert.equal(policy.includes("img-src https:"), assets)
    }
  const sockets = csp({ scripts: true, assets: true }, "https://news.example:8040/read")
  assert.match(sockets, /connect-src https: wss:\/\/news.example:8040;/)
  assert.ok(!sockets.includes("wss:;"))
  assert.ok(!csp({ scripts: false, assets: true }, site).includes("wss:"))
})

test("CSP blocks page-created windows even with script and resource exceptions", () => {
  for (const scripts of [false, true])
    for (const assets of [false, true]) {
      const policy = csp({ scripts, assets }, site)
      const sandbox = policy.split("; ").filter((rule) => rule.startsWith("sandbox "))
      const allowed = ["sandbox", "allow-same-origin", "allow-forms", "allow-downloads"]
      if (scripts) allowed.push("allow-scripts")
      assert.deepEqual(sandbox, [allowed.join(" ")])
      assert.doesNotMatch(policy, /allow-popups|allow-top-navigation/)
    }
})

test("attachments, PDF responses and unrecognized documents stay on the review path", () => {
  for (const mime of ["application/pdf; version=1.7", "APPLICATION/OCTET-STREAM", "application/zip", ""])
    assert.equal(needsReview(mime, ""), true)
  assert.equal(needsReview("text/html", "attachment; filename=doc.html"), true)
  assert.equal(needsReview("text/html", "unknown-disposition"), true)
  assert.equal(needsReview("text/html", "INLINE ; filename=doc.html"), false)
  assert.equal(needsReview("Text/HTML; charset=UTF-8", "inline"), false)
  assert.equal(needsReview("image/png", ""), false)
})

// A small fake of XPCOM's notification order. It also executes policy.js as a
// classic chrome script, so an accidental Node-only import breaks the suite.
function host(overrides = {}, timers = { setTimeout, clearTimeout }) {
  const observers = new Map()
  const classes = new Set()
  const categories = new Set()
  const registrar = {
    registerFactory(id) {
      classes.add(id)
    },
    unregisterFactory(id) {
      classes.delete(id)
    },
  }
  const cp = {
    TYPE_DOCUMENT: 1,
    TYPE_SUBDOCUMENT: 2,
    TYPE_SCRIPT: 3,
    TYPE_IMAGE: 4,
    TYPE_BEACON: 5,
    TYPE_CSP_REPORT: 6,
    TYPE_PING: 7,
    TYPE_SPECULATIVE: 8,
    TYPE_SAVEAS_DOWNLOAD: 9,
    TYPE_WEBSOCKET: 10,
    ACCEPT: 1,
    REJECT_POLICY: -5,
  }
  const sandbox = {
    URL,
    ...timers,
    Components: {
      ID: (id) => id,
      interfaces: {
        nsIContentPolicy: cp,
        nsIRequest: { LOAD_ANONYMOUS: 64 },
        nsIChannel: { DISPOSITION_ATTACHMENT: 1 },
      },
      results: { NS_ERROR_BLOCKED_BY_POLICY: "blocked", NS_BINDING_ABORTED: "canceled" },
      manager: { QueryInterface: () => registrar },
    },
    ChromeUtils: { generateQI: () => () => {} },
    Services: {
      obs: {
        addObserver: (observer, name) => observers.set(name, observer),
        removeObserver: (_, name) => observers.delete(name),
      },
      catMan: {
        addCategoryEntry: (_, contract) => categories.add(contract),
        deleteCategoryEntry: (_, contract) => categories.delete(contract),
      },
    },
  }
  vm.runInNewContext(fs.readFileSync(path, "utf8"), sandbox)
  const browser = { currentURI: { spec: site + "/inbox" }, browsingContext: { id: 7, isContent: true } }
  browser.browsingContext.top = browser.browsingContext
  const tab = { id: 2, revision: 1, browser }
  const permissions = {}
  const messages = []
  const stop = sandbox.CairnPolicy.install({
    tabs: () => [tab],
    permissions: () => permissions,
    blocked: (_, why) => messages.push(why),
    request: async () => ({ allow: true }),
    ...overrides,
  })
  const make = (url = site + "/page", type = cp.TYPE_DOCUMENT) => ({
    loadInfo: {
      targetBrowsingContext: browser.browsingContext,
      externalContentPolicyType: type,
      loadingPrincipal: { originNoSuffix: site, isContentPrincipal: true },
    },
    URI: { spec: url },
    suspendCount: 0,
    responseStatus: 200,
    requestMethod: "GET",
    loadFlags: 0,
    headers: { "Content-Type": "text/html" },
    sent: {},
    modifications: [],
    QueryInterface() {
      return this
    },
    setRequestHeader(key, value) {
      this.sent[key] = value
    },
    getResponseHeader(key) {
      if (!(key in this.headers)) throw Error()
      return this.headers[key]
    },
    setResponseHeader(key, value, merge) {
      this.modifications.push([key, value, merge])
    },
    suspend() {
      this.suspendCount++
    },
    resume() {
      this.suspendCount--
    },
    cancel(reason) {
      this.canceled = reason
    },
  })
  function emit(channel, topic) {
    observers.get(topic).observe(channel, topic)
  }
  return {
    make,
    emit,
    tab,
    cp,
    permissions,
    messages,
    policy: observers.get("http-on-modify-request"),
    cancel: () => stop.cancel(tab),
    stop() {
      stop()
      assert.equal(observers.size + classes.size + categories.size, 0)
    },
  }
}

test("top-level requests wait for Rust, and stale tab generations never resume an approved load", async () => {
  const h = host({
    request: async (tab, url, kind, source) => ({
      allow: tab.id === 2 && url === site + "/page" && kind === "mainFrame" && source === site + "/inbox",
    }),
  })
  const accepted = h.make()
  h.emit(accepted, "http-on-modify-request")
  assert.equal(accepted.suspendCount, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(accepted.suspendCount, 0)
  assert.equal(accepted.canceled, undefined)
  const rejected = h.make(other + "/page")
  h.emit(rejected, "http-on-modify-request")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(rejected.canceled, "canceled")
  const stale = h.make()
  h.emit(stale, "http-on-modify-request")
  h.tab.revision++
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(stale.suspendCount, 0)
  assert.equal(stale.canceled, "canceled")
  const pending = h.make()
  h.emit(pending, "http-on-modify-request")
  h.stop()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(pending.canceled, "canceled")
  assert.equal(pending.suspendCount, 0)
  h.stop()
})

test("lost Rust connections cancel a suspended navigation", async () => {
  const h = host({ request: () => Promise.reject(Error("closed")) })
  const channel = h.make()
  h.emit(channel, "http-on-modify-request")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(channel.canceled, "canceled")
  assert.equal(channel.suspendCount, 0)
  h.stop()
})

test("a newer request in the same tab supersedes an unanswered navigation", async () => {
  const replies = []
  const h = host({ request: () => new Promise((resolve) => replies.push(resolve)) })
  const first = h.make()
  const next = h.make(other)
  h.emit(first, "http-on-modify-request")
  h.emit(first, "http-on-modify-request")
  assert.equal(replies.length, 1)
  assert.equal(first.suspendCount, 1)
  h.emit(next, "http-on-modify-request")
  assert.equal(first.canceled, "canceled")
  assert.equal(first.suspendCount, 0)
  replies[0]({ allow: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(next.suspendCount, 1)
  replies[1]({ allow: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(next.suspendCount, 0)
  assert.equal(next.canceled, undefined)
  const closed = h.make()
  h.emit(closed, "http-on-modify-request")
  h.cancel()
  h.cancel()
  assert.equal(closed.canceled, "canceled")
  assert.equal(closed.suspendCount, 0)
  h.stop()
})

test("a timed-out decision cannot be approved by a late Rust reply", async () => {
  let expire, answer
  const h = host(
    {
      request: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    },
    {
      setTimeout(callback, delay) {
        assert.equal(delay, 15000)
        expire = callback
        return 1
      },
      clearTimeout(id) {
        assert.equal(id, 1)
      },
    },
  )
  const channel = h.make()
  h.emit(channel, "http-on-modify-request")
  expire()
  assert.equal(channel.suspendCount, 0)
  assert.equal(channel.canceled, "canceled")
  answer({ allow: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(channel.suspendCount, 0)
  h.stop()
})

test("resource grants strip third-party credentials and response cookies without changing the site", () => {
  const h = host()
  const denied = h.make(other, h.cp.TYPE_IMAGE)
  h.emit(denied, "http-on-modify-request")
  assert.equal(denied.canceled, "blocked")
  assert.deepEqual(h.messages, ["Third-party resource blocked"])
  h.permissions[site] = { assets: true, scripts: false }
  for (const url of [site, other]) {
    const channel = h.make(url, h.cp.TYPE_IMAGE)
    channel.headers["Set-Cookie"] = "test=1"
    for (const event of ["http-on-modify-request", "http-on-before-connect", "http-on-examine-response"])
      h.emit(channel, event)
    assert.equal(channel.canceled, undefined)
    assert.equal(channel.loadFlags, url === site ? 0 : 64)
    assert.deepEqual(channel.sent, url === site ? {} : { Cookie: "", Authorization: "" })
    assert.deepEqual(channel.modifications, url === site ? [] : [["Set-Cookie", "", false]])
  }
  h.stop()
})

test("a missing loading principal cannot borrow the visible site's permissions", () => {
  const h = host()
  h.permissions[site] = { scripts: true, assets: true }
  const channel = h.make(site, h.cp.TYPE_SCRIPT)
  channel.loadInfo.loadingPrincipal = null
  h.emit(channel, "http-on-modify-request")
  assert.equal(channel.canceled, "blocked")
  assert.deepEqual(h.messages, ["Request without a site blocked"])
  h.stop()
})

test("nested frame resources and unowned site navigations never gain top-level authority", () => {
  const h = host()
  h.permissions[site] = { scripts: true, assets: true }
  for (const type of [h.cp.TYPE_DOCUMENT, h.cp.TYPE_SUBDOCUMENT, h.cp.TYPE_SCRIPT, h.cp.TYPE_IMAGE]) {
    const frame = h.make(site, type)
    const top = frame.loadInfo.targetBrowsingContext
    frame.loadInfo.targetBrowsingContext = { top, parent: top, id: 9, isContent: true }
    assert.equal(h.policy.shouldLoad(frame.URI, frame.loadInfo), h.cp.REJECT_POLICY)
    h.emit(frame, "http-on-modify-request")
    assert.equal(frame.canceled, "blocked")
    assert.equal(frame.suspendCount, 0)
  }
  const document = h.make()
  const blank = { spec: "about:blank" }
  assert.equal(h.policy.shouldLoad(blank, document.loadInfo), h.cp.ACCEPT)
  document.loadInfo.triggeringPrincipal = { isContentPrincipal: true }
  assert.equal(h.policy.shouldLoad(blank, document.loadInfo), h.cp.REJECT_POLICY)
  document.loadInfo.targetBrowsingContext = null
  assert.equal(h.policy.shouldLoad(document.URI, document.loadInfo), h.cp.REJECT_POLICY)
  h.stop()
})

test("reports, speculative requests, direct transfers and unrelated sockets stay blocked", () => {
  const h = host()
  h.permissions[site] = { scripts: true, assets: true }
  for (const type of [
    h.cp.TYPE_BEACON,
    h.cp.TYPE_PING,
    h.cp.TYPE_CSP_REPORT,
    h.cp.TYPE_SPECULATIVE,
    h.cp.TYPE_SAVEAS_DOWNLOAD,
  ]) {
    const channel = h.make(site, type)
    h.emit(channel, "http-on-modify-request")
    assert.equal(channel.canceled, "blocked")
  }
  for (const uri of ["wss://news.example:8000/", "ws://news.example/", "wss://images.example/"]) {
    const socket = h.make(uri, h.cp.TYPE_WEBSOCKET)
    h.emit(socket, "http-on-modify-request")
    assert.equal(socket.canceled, "blocked")
  }
  const allowed = h.make("wss://news.example/", h.cp.TYPE_WEBSOCKET)
  h.emit(allowed, "http-on-modify-request")
  assert.equal(allowed.canceled, undefined)
  h.stop()
})

test("cached and new pages receive the correct additional policy after every redirect", () => {
  const h = host()
  h.permissions[site] = { scripts: true, assets: false }
  for (const topic of [
    "http-on-examine-response",
    "http-on-examine-cached-response",
    "http-on-examine-merged-response",
  ]) {
    for (const url of [site, other]) {
      const channel = h.make(url)
      h.emit(channel, topic)
      const [name, value, merge] = channel.modifications[0]
      assert.equal(name, "Content-Security-Policy")
      assert.equal(merge, true)
      assert.equal(value.includes("script-src 'none'"), url === other)
      assert.equal(h.tab.browser.browsingContext.allowJavascript, url === site)
    }
  }
  const redirect = h.make()
  redirect.responseStatus = 302
  redirect.headers.Location = "file:///private/fixture"
  h.emit(redirect, "http-on-examine-response")
  assert.equal(redirect.canceled, "blocked")
  const failure = h.make()
  failure.setResponseHeader = () => {
    throw Error("read-only")
  }
  h.emit(failure, "http-on-examine-response")
  assert.equal(failure.canceled, "blocked")
  h.stop()
})

test("a claimed download never renders, unclaimed files and nested frames are canceled", () => {
  const downloads = []
  const h = host({
    download: (tab, channel) => {
      downloads.push(tab.id)
      return channel.URI.spec === site
    },
  })
  for (const url of [site, other]) {
    const channel = h.make(url)
    channel.headers["Content-Type"] = "application/pdf"
    h.emit(channel, "http-on-examine-response")
    assert.equal(channel.canceled, url === site ? undefined : "blocked")
    assert.deepEqual(channel.modifications, [])
  }
  const frame = h.make(site, h.cp.TYPE_SUBDOCUMENT)
  frame.headers["Content-Type"] = "application/octet-stream"
  h.emit(frame, "http-on-examine-response")
  assert.equal(frame.canceled, "blocked")
  assert.deepEqual(downloads, [2, 2])
  const link = h.make(site)
  link.contentDisposition = 1
  h.emit(link, "http-on-examine-response")
  h.emit(link, "http-on-examine-merged-response")
  assert.deepEqual(downloads, [2, 2, 2])
  for (const uri of ["file:///private/fixture", "http://example.org", "javascript:1", "data:,hello"])
    assert.equal(h.policy.shouldLoad({ spec: uri }, h.make().loadInfo), h.cp.REJECT_POLICY)
  assert.equal(h.policy.shouldLoad({ spec: site }, frame.loadInfo), h.cp.REJECT_POLICY)
  assert.equal(h.policy.shouldLoad({ spec: site }, h.make().loadInfo), h.cp.ACCEPT)
  h.stop()
})

test("a bodyless cache revalidation waits for the combined document", () => {
  const h = host()
  const channel = h.make()
  channel.responseStatus = 304
  channel.headers = {}
  h.emit(channel, "http-on-examine-response")
  assert.equal(channel.canceled, undefined)
  assert.deepEqual(channel.modifications, [])
  channel.headers = { "Content-Type": "text/html" }
  h.emit(channel, "http-on-examine-merged-response")
  assert.match(channel.modifications[0][1], /script-src 'none'/)
  h.stop()
})

test("a download link follows redirects and stages its final inline response only once", () => {
  const downloads = []
  const h = host({
    download(tab, channel) {
      downloads.push(channel.URI.spec)
      return true
    },
  })
  h.tab.forceDownload = true
  for (const status of [301, 302, 303, 307, 308]) {
    const redirect = h.make()
    redirect.responseStatus = status
    redirect.headers = { Location: "/next" }
    h.emit(redirect, "http-on-examine-response")
    assert.equal(redirect.canceled, undefined)
    assert.match(redirect.modifications[0][1], /script-src 'none'/)
    assert.match(redirect.modifications[0][1], /sandbox allow-same-origin allow-forms allow-downloads;/)
  }
  assert.equal(h.tab.forceDownload, true)
  assert.deepEqual(downloads, [])
  const image = h.make(site, h.cp.TYPE_IMAGE)
  h.emit(image, "http-on-examine-response")
  assert.equal(h.tab.forceDownload, true)
  const final = h.make(other)
  final.headers["Content-Disposition"] = "inline"
  h.emit(final, "http-on-examine-cached-response")
  h.emit(final, "http-on-examine-merged-response")
  assert.equal(h.tab.forceDownload, false)
  assert.deepEqual(downloads, [other])
  assert.deepEqual(final.modifications, [])
  const ordinary = h.make()
  h.emit(ordinary, "http-on-examine-response")
  assert.match(ordinary.modifications[0][1], /script-src 'none'/)
  assert.deepEqual(downloads, [other])
  h.stop()
})

test("3xx bodies without a redirect still require document and download policy", () => {
  const h = host()
  for (const status of [300, 302, 305, 399]) {
    const page = h.make()
    page.responseStatus = status
    if (status === 300) page.headers.Location = other
    h.emit(page, "http-on-examine-response")
    assert.match(page.modifications[0][1], /script-src 'none'/)
    const file = h.make()
    file.responseStatus = status
    file.headers = {}
    h.emit(file, "http-on-examine-response")
    assert.equal(file.canceled, "blocked")
  }
  for (const status of [204, 205]) {
    h.tab.forceDownload = true
    const empty = h.make()
    empty.responseStatus = status
    empty.headers = {}
    h.emit(empty, "http-on-examine-response")
    assert.equal(empty.canceled, undefined)
    assert.equal(h.tab.forceDownload, false)
    assert.deepEqual(empty.modifications, [])
  }
  const malformed = h.make()
  malformed.responseStatus = 307
  malformed.headers.Location = "https://["
  h.emit(malformed, "http-on-examine-response")
  assert.equal(malformed.canceled, "blocked")
  h.stop()
})

test("requests detached from a website are canceled, independent system checks are untouched", () => {
  const h = host()
  const channel = h.make(site, h.cp.TYPE_IMAGE)
  channel.loadInfo.targetBrowsingContext = null
  h.emit(channel, "http-on-modify-request")
  assert.equal(channel.canceled, "canceled")
  const system = h.make()
  system.loadInfo.targetBrowsingContext = null
  system.loadInfo.loadingPrincipal = { isSystemPrincipal: true }
  h.emit(system, "http-on-modify-request")
  assert.equal(system.canceled, undefined)
  assert.equal(system.suspendCount, 0)
  h.stop()
})
