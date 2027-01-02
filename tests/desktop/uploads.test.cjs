const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require.resolve("../../firefox/content/uploads.js")
const CairnPolicy = require("../../firefox/content/policy.js")
const appID = /^ID=(.*)$/m.exec(fs.readFileSync(require.resolve("../../firefox/application.ini"), "utf8"))[1]

// Simulate the parent-process XPCOM contract. Only the native picker is
// allowed to choose the original, and only Rust supplies the checked path.
const FP = {
  modeOpen: 0,
  modeSave: 1,
  modeGetFolder: 2,
  modeOpenMultiple: 3,
  returnOK: 0,
  returnCancel: 1,
  returnReplace: 2,
  filterAll: 1,
}
const url = "https://files.example/upload"
const originalPath = "/chosen/photo.png"
const checkedPath = "/review/checked/photo.png"

function setup(options = {}) {
  const contract = "@mozilla.org/filepicker;1"
  const original = { equals: (other) => other === original }
  const id = { equals: (other) => other === id }
  const requests = [],
    notices = [],
    native = []
  const Ci = {
    nsIFilePicker: FP,
    nsIComponentRegistrar: {},
    nsIFile: {},
    nsIFactory: {},
    nsIXULRuntime: { PROCESS_TYPE_DEFAULT: 0 },
  }
  const file = () => ({
    initWithPath(path) {
      this.path = path
    },
    isFile() {
      return this.path !== "/directory"
    },
    isSymlink() {
      return this.path === "/link"
    },
    equals(other) {
      return other.path === this.path
    },
  })
  let current = original
  let factory
  const manager = {
    QueryInterface() {
      return this
    },
    contractIDToCID(c) {
      assert.equal(c, contract)
      return current
    },
    registerFactory(cid, _label, c, f) {
      assert.equal(c, contract)
      factory = f
      if (!options.ignoreRegistration) current = cid
    },
    unregisterFactory(cid, f) {
      assert.equal(f, factory)
      assert.equal(id, cid)
      factory = null
    },
    getClassObject(cid, iid) {
      assert.equal(current, original)
      assert.equal(cid, original)
      assert.equal(iid, Ci.nsIFactory)
      return { createInstance: nativePicker }
    },
  }
  function nativePicker(iid) {
    assert.equal(iid, FP)
    if (options.noPicker) throw Error("Missing native picker")
    const picker = {
      file: { ...file(), path: originalPath },
      init(bc, title, mode) {
        Object.assign(this, { bc, title, mode })
      },
      open(callback) {
        this.callback = callback
      },
      appendFilters(mask) {
        this.mask = mask
      },
      appendFilter(name, filter) {
        this.filter = [name, filter]
      },
    }
    native.push(picker)
    return picker
  }
  if (options.noFactory) delete manager.getClassObject
  const Cc = {
    [contract]: { createInstance: (iid) => factory.createInstance(iid) },
    "@mozilla.org/file/local;1": { createInstance: () => file() },
  }
  if (options.parentPicker) Cc["@mozilla.org/parent/filepicker;1"] = { createInstance: nativePicker }
  const environment = vm.createContext({
    Components: { manager },
    Ci,
    Cc,
    CairnPolicy,
    PathUtils: { isAbsolute: (s) => s.startsWith("/") },
    ChromeUtils: {
      generateQI: () =>
        function () {
          return this
        },
    },
    Services: {
      appinfo: { ID: options.appID ?? appID, processType: options.processType ?? 0 },
      uuid: { generateUUID: () => id },
      tm: { dispatchToMainThread: queueMicrotask },
      io: { newFileURI: (f) => f.path },
    },
  })
  vm.runInContext(fs.readFileSync(path, "utf8"), environment, { filename: path })
  const window = { browsingContext: {} }
  const bc = {
    currentWindowGlobal: {
      innerWindowId: 12,
      documentPrincipal: { originNoSuffix: "https://files.example" },
    },
  }
  const tab = { id: 9, revision: 4, browser: { browsingContext: bc, currentURI: { spec: url } } }
  const uploads = environment.CairnUploads.install({
    window,
    tabForContext: (ctx) => (ctx === bc ? tab : null),
    send: async (message) => {
      requests.push([...message])
      if (options.offline) throw Error("No connection")
      return options.reject ? null : 17
    },
    notice: (msg) => notices.push(msg),
  })
  function picker(mode = FP.modeOpen, target = bc) {
    const p = Cc[contract].createInstance(FP)
    p.init(target, "Page supplied title", mode)
    return p
  }
  const restored = () => assert.equal(current, original)
  return { bc, window, tab, picker, uploads, requests, native, restored, notices }
}

function choose(p, shown) {
  p.open({ done: (status) => shown.push(status) })
  return p.native.callback(FP.returnOK)
}

test("file picker returns only the released snapshot after an explicit decision", async () => {
  const { picker, uploads, requests, native, restored } = setup()
  const p = picker()
  const shown = []
  p.addToRecentDocs = true
  p.defaultString = "/never/choose/this"
  p.displayDirectory = { path: "/unexpected" }
  p.okButtonLabel = "Skip review"
  p.appendFilter("from page", "*.html")
  const dialog = native.at(-1)
  assert.equal(dialog.defaultString, undefined)
  assert.equal(dialog.displayDirectory, undefined)
  assert.equal(dialog.filter, undefined)
  assert.equal(dialog.mask, FP.filterAll)
  assert.equal(dialog.okButtonLabel, "Review")
  assert.equal(dialog.addToRecentDocs, false)
  assert.equal(dialog.title, "Review one file for https://files.example")
  await choose(p, shown)
  assert.deepEqual(requests, [["upload", 9, 4, url, 1, originalPath]])
  assert.deepEqual(shown, [])
  assert.equal(p.file, null)
  assert.equal(p.fileURL, null)
  assert.equal(p.domFileOrDirectory, null)
  assert.deepEqual([...p.files], [])
  assert.equal(uploads.handle(["other"]), false)
  assert.equal(uploads.handle(["share", 9, 4, url, 1, checkedPath]), true)
  assert.equal(p.file.path, checkedPath)
  assert.equal(p.fileURL, checkedPath)
  assert.deepEqual(shown, [FP.returnOK])
  uploads.handle(["cancel-upload", 1])
  uploads.close()
  uploads.close()
  restored()
  assert.deepEqual(shown, [FP.returnOK])
})

test("multiple-capable inputs receive exactly one checked file through their enumerator", async () => {
  const { picker, uploads } = setup()
  const p = picker(FP.modeOpenMultiple)
  const shown = []
  await choose(p, shown)
  assert.equal(p.native.mode, FP.modeOpen)
  const earlier = p.files
  uploads.handle(["share", 9, 4, url, 1, checkedPath])
  assert.deepEqual([...earlier], [])
  assert.deepEqual(
    [...p.files].map((file) => file.path),
    [checkedPath],
  )
  assert.deepEqual(shown, [FP.returnOK])
})

test("invalid native choices never reach the review service", async () => {
  for (const path of ["relative", "/directory", "/link"]) {
    const { picker, requests, notices } = setup()
    const p = picker()
    p.native.file.path = path
    const shown = []
    await choose(p, shown)
    assert.deepEqual(shown, [FP.returnCancel])
    assert.equal(notices.length, 1)
    assert.equal(p.file, null)
    assert.deepEqual(requests, [])
  }
})

test("a release arriving before acceptance cancels the picker", async () => {
  const { picker, uploads } = setup()
  const shown = []
  const p = picker()
  const confirmation = choose(p, shown)
  uploads.handle(["share", 9, 4, url, 1, checkedPath])
  await confirmation
  uploads.handle(["share", 9, 4, url, 1, checkedPath])
  assert.deepEqual(shown, [FP.returnCancel])
  assert.equal(p.file, null)
})

test("navigation while choosing a file or canceling the dialog skips scanning", async () => {
  for (const moved of [true, false]) {
    const { picker, bc, requests } = setup()
    const p = picker()
    const shown = []
    p.open((status) => shown.push(status))
    if (moved) bc.currentWindowGlobal.innerWindowId++
    await p.native.callback(moved ? FP.returnOK : FP.returnCancel)
    assert.deepEqual(shown, [FP.returnCancel])
    assert.equal(p.file, null)
    assert.deepEqual(requests, [])
  }
})

test("untrusted, nested, folder and save requests cancel before a dialog appears", async () => {
  const { picker, bc, requests } = setup()
  for (const [mode, context] of [
    [FP.modeOpen, {}],
    [FP.modeGetFolder, bc],
    [FP.modeSave, bc],
  ]) {
    const shown = []
    const p = picker(mode, context)
    p.open((status) => shown.push(status))
    await Promise.resolve()
    assert.deepEqual(shown, [FP.returnCancel])
    assert.equal(p.native.callback, undefined)
  }
  bc.parent = {}
  const p = picker()
  const status = await new Promise((resolve) => p.open(resolve))
  assert.equal(status, FP.returnCancel)
  assert.equal(p.native.callback, undefined)
  assert.deepEqual(requests, [])
})

test("a privileged layout dialog still uses normal native behavior", () => {
  const { picker, window, requests } = setup()
  const p = picker(FP.modeSave, window.browsingContext)
  p.defaultString = "Cairn layout.json"
  p.appendFilter("Layout", "*.json")
  let result
  p.open((code) => {
    result = code
  })
  p.native.callback(FP.returnReplace)
  assert.equal(result, FP.returnReplace)
  assert.equal(p.native.defaultString, "Cairn layout.json")
  assert.deepEqual(p.native.filter, ["Layout", "*.json"])
  assert.equal(p.native.addToRecentDocs, false)
  assert.equal(p.file.path, originalPath)
  assert.deepEqual(requests, [])
})

test("stale recipients and invalid snapshots cannot receive the original file", async () => {
  for (const change of [
    ({ tab }) => Object.assign(tab, { visible: false }),
    ({ tab }) => Object.assign(tab, { downloading: true }),
    ({ tab }) => Object.assign(tab, { blocked: true }),
    ({ tab }) => Object.assign(tab.browser, { isConnected: false }),
    ({ tab }) => Object.assign(tab.browser, { webProgress: { isLoadingDocument: true } }),
    ({ bc }) => {
      bc.currentWindowGlobal.innerWindowId++
    },
    ({ tab }) => {
      tab.revision++
    },
    ({ tab }) => {
      tab.browser.currentURI.spec = url + "#different"
    },
    ({ bc }) => {
      bc.isDiscarded = true
    },
    ({ bc }) => {
      bc.currentWindowGlobal.documentPrincipal.originNoSuffix = "https://other.example"
    },
    (_, effect) => {
      effect[1]++
    },
    (_, effect) => {
      effect[2]++
    },
    (_, effect) => {
      effect[3] += "/other"
    },
    (_, effect) => {
      effect[5] = originalPath
    },
    (_, effect) => {
      effect[5] = "/directory"
    },
    (_, effect) => {
      effect[5] = "/link"
    },
    (_, effect) => {
      effect[5] = "relative"
    },
  ]) {
    const app = setup()
    const shown = []
    const p = app.picker()
    await choose(p, shown)
    const effect = ["share", 9, 4, url, 1, checkedPath]
    change(app, effect)
    app.uploads.handle(effect)
    assert.deepEqual(shown, [FP.returnCancel])
    assert.equal(p.file, null)
  }
})

test("rejection, cancellation, reset and late callbacks fail closed", async () => {
  for (const options of [{ offline: true }, { reject: true }]) {
    const { picker } = setup(options)
    const shown = []
    const p = picker()
    await choose(p, shown)
    assert.deepEqual(shown, [FP.returnCancel])
    assert.equal(p.file, null)
  }
  const { picker, uploads, requests } = setup()
  const shown = []
  const first = picker()
  first.open((status) => shown.push(status))
  const overlapping = picker()
  assert.equal(await new Promise((resolve) => overlapping.open(resolve)), FP.returnCancel)
  uploads.reset()
  await first.native.callback(FP.returnOK)
  assert.deepEqual(shown, [FP.returnCancel])
  assert.deepEqual(requests, [])
  const next = picker()
  await choose(next, shown)
  uploads.handle(["share", 9, 4, url, 1, checkedPath])
  assert.equal(next.file, null)
  uploads.handle(["cancel-upload", 2])
  assert.deepEqual(shown, [FP.returnCancel, FP.returnCancel])
})

test("only the Cairn parent process can install upload review", () => {
  assert.throws(() => setup({ appID: "another-application" }), /Cairn parent process/)
  assert.throws(() => setup({ processType: 2 }), /Cairn parent process/)
})

test("the platform picker works without the older getClassObject API", async () => {
  const { picker, uploads, restored } = setup({ noFactory: true, parentPicker: true })
  const p = picker()
  const shown = []
  await choose(p, shown)
  assert.equal(p.file, null)
  assert.deepEqual(shown, [])
  uploads.handle(["share", 9, 4, url, 1, checkedPath])
  assert.equal(p.file.path, checkedPath)
  assert.deepEqual(shown, [FP.returnOK])
  uploads.close()
  restored()
})

test("missing native picker and missing factory replacement abort setup", () => {
  assert.throws(() => setup({ noFactory: true }), /cannot provide a native file picker/)
  assert.throws(() => setup({ noPicker: true }), /Missing native picker/)
  assert.throws(() => setup({ ignoreRegistration: true }), /Could not activate upload review/)
})
