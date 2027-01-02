const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const { join } = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const policy = require("../../firefox/content/policy.js")
const source = readFileSync(join(__dirname, "../../firefox/content/downloads.js"), "utf8")
const tick = () => new Promise((resolve) => setImmediate(resolve))
const contract = "@mozilla.org/uriloader/external-helper-app-service;1"
const origin = "https://transfer.example/"
function response(overrides = {}) {
  return {
    URI: {
      spec: origin + "file",
      fileName: "example%20file.txt",
      QueryInterface() {
        return this
      },
    },
    responseStatus: 200,
    contentLength: 6,
    contentDisposition: 0,
    getResponseHeader() {
      throw Error("absent")
    },
    cancel() {
      this.cancelled = true
    },
    ...overrides,
  }
}
async function fixture(t, { ready = true, ack, occupied = false } = {}) {
  const sent = [],
    events = [],
    timers = new Set()
  const tab = { id: 8, revision: 3 }
  const host = {
    tabs: new Map([[tab.id, tab]]),
    state: { session: 1, files: { current: null } },
    notice: (message) => events.push(message),
    pageEvent: (_tab, kind) => events.push(kind),
    async send(message) {
      sent.push(Array.from(message))
      if (message[0] === "reserve") return [sent.length + 70, "/temporary/download.part"]
      if (message[0] === "download") return ack ? ack() : message[5]
    },
  }
  const native = {}
  let delegate = native,
    cid = "original",
    target,
    stopped
  const token = { equals: (other) => other === token }
  const registrar = {
    contractIDToCID: () => cid,
    registerFactory(id, _, name, factory) {
      assert.equal(name, contract)
      cid = id
      delegate = factory ? factory.createInstance() : native
    },
    unregisterFactory(id) {
      assert.equal(id, cid)
    },
  }
  const saver = {
    QueryInterface() {
      return this
    },
    onStartRequest() {},
    setTarget(file, keep) {
      target = file.path
      assert.equal(keep, false)
    },
    onDataAvailable() {},
    onStopRequest(_, status) {
      if (status !== 0) this.finish(status)
    },
    finish(status) {
      stopped = status
    },
    flushed(status = stopped) {
      this.observer?.onSaveComplete(this, status)
    },
  }
  const context = {
    Services: {
      appinfo: { ID: "{1e348620-1c1a-45be-a0ac-b832377ae4bf}", processType: 0 },
      uuid: { generateUUID: () => token },
    },
    Cc: {
      [contract]: { getService: () => delegate },
      "@mozilla.org/file/local;1": {
        createInstance: () => ({
          initWithPath(p) {
            this.path = p
          },
          exists: () => occupied,
        }),
      },
      "@mozilla.org/network/background-file-saver;1?mode=streamlistener": { createInstance: () => saver },
    },
    Components: { manager: { QueryInterface: () => registrar }, isSuccessCode: (status) => status === 0 },
    Ci: { nsIXULRuntime: { PROCESS_TYPE_DEFAULT: 0 }, nsIChannel: { DISPOSITION_ATTACHMENT: 1 } },
    Cr: { NS_BINDING_ABORTED: 2, NS_ERROR_FAILURE: 1, NS_OK: 0 },
    ChromeUtils: {
      generateQI: () =>
        function () {
          return this
        },
    },
    PathUtils: { isAbsolute: (path) => path.startsWith("/") },
    CairnPolicy: policy,
    setTimeout: (fn) => {
      timers.add(fn)
      return fn
    },
    clearTimeout: (fn) => timers.delete(fn),
  }
  vm.runInNewContext(source, context)
  const control = context.CairnDownloads.install(host)
  t.after(() => {
    control.close()
    assert.equal(delegate, native)
    assert.equal(timers.size, 0)
  })
  if (ready) {
    control.sync(host.state)
    await tick()
  }
  return {
    host,
    tab,
    sent,
    events,
    saver,
    control,
    delegate,
    timers,
    target: () => target,
    complete: () => sent.filter((m) => m[0] === "complete"),
  }
}
function receive(f, channel, count = 6, status = 0) {
  assert.equal(f.control.download(f.tab, channel), true)
  const listener = f.delegate.createListener("application/octet-stream", channel)
  listener.onStartRequest(channel)
  if (!channel.cancelled) {
    listener.onDataAvailable(channel, {}, 0, count)
    listener.onStopRequest(channel, status)
  }
  return listener
}

test("only an approved channel is saved and Rust receives completion after the final disk write", async (t) => {
  const f = await fixture(t)
  const unowned = response()
  f.delegate.doContent("application/pdf", unowned)
  assert.equal(unowned.cancelled, true)
  assert.equal(f.target(), undefined)
  const channel = response()
  receive(f, channel)
  await tick()
  assert.equal(channel.contentDisposition, 1)
  assert.equal(f.target(), "/temporary/download.part")
  assert.deepEqual(f.sent[1], ["download", 8, 3, origin + "file", "example file.txt", 71])
  assert.deepEqual(f.complete(), [])
  const impostor = response()
  f.delegate.createListener("application/octet-stream", impostor)
  assert.equal(impostor.cancelled, true)
  f.saver.flushed()
  f.saver.flushed()
  await tick()
  assert.deepEqual(f.complete(), [["complete", 71, true]])
})

test("partial, busy, insecure and stale responses are denied before any file opens", async (t) => {
  const f = await fixture(t, { ready: false })
  assert.equal(f.control.download(f.tab, response()), false)
  f.control.sync(f.host.state)
  await tick()
  for (const status of [204, 206, 301, 404, 500])
    assert.equal(f.control.download(f.tab, response({ responseStatus: status })), false)
  assert.equal(f.control.download(f.tab, response({ URI: { spec: "http://transfer.example/" } })), false)
  assert.equal(f.control.download({ ...f.tab }, response()), false)
  f.host.state.files.current = { phase: "review" }
  assert.equal(f.control.download(f.tab, response()), false)
  assert.equal(f.target(), undefined)
  assert.equal(f.sent.length, 1)
})

test("a short body or disk failure never yields a successful completion", async (t) => {
  for (const [count, finalStatus] of [
    [4, 0],
    [6, 1],
  ]) {
    const f = await fixture(t)
    receive(f, response(), count)
    f.saver.flushed(finalStatus)
    await tick()
    assert.deepEqual(f.complete(), [["complete", 71, false]])
  }
})

test("a compressed response compares the decoded bytes in Rust, not the wire length", async (t) => {
  const f = await fixture(t)
  receive(f, response({ getResponseHeader: () => "gzip", contentLength: 30 }))
  f.saver.flushed()
  await tick()
  assert.deepEqual(f.complete(), [["complete", 71, true]])
})

test("discard, timeout and session reset release a pending stream only once", async (t) => {
  for (const reason of ["cancel", "timeout", "reset"]) {
    const f = await fixture(t)
    const channel = response()
    assert.ok(f.control.download(f.tab, channel))
    assert.equal(f.control.download(f.tab, response()), false)
    if (reason === "reset") {
      f.host.state.session++
      f.control.reset()
    } else if (reason === "timeout") {
      for (const callback of f.timers) callback()
    } else f.control.cancel(71)
    assert.equal(channel.cancelled, true)
    await tick()
    assert.deepEqual(f.complete(), reason === "reset" ? [] : [["complete", 71, false]])
  }
})

test("a rejected reservation cannot pass a late save callback to Rust", async (t) => {
  let answer
  const decision = new Promise((resolve) => {
    answer = resolve
  })
  const f = await fixture(t, { ack: () => decision })
  receive(f, response())
  f.saver.flushed()
  answer(null)
  await tick()
  assert.deepEqual(f.complete(), [])
  assert.equal(f.sent.filter((m) => m[0] === "reserve").length, 2)
})

test("an occupied staging path never becomes an overwrite", async (t) => {
  const f = await fixture(t, { occupied: true })
  const channel = response()
  receive(f, channel)
  await tick()
  assert.equal(channel.cancelled, true)
  assert.equal(f.target(), undefined)
  assert.deepEqual(f.complete(), [["complete", 71, false]])
})
