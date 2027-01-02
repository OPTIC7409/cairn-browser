// Cairn chrome only. Gecko routes remote file inputs (including showPicker())
// through FilePickerParent. Hold its callback until Rust releases a snapshot.
// No web content script, file path received from a page or persistent registration.
var CairnUploads = (() => {
  "use strict"

  function install({ window, tabForContext, send, notice }) {
    if (
      Services.appinfo.ID !== "{1e348620-1c1a-45be-a0ac-b832377ae4bf}" ||
      Services.appinfo.processType !== Ci.nsIXULRuntime.PROCESS_TYPE_DEFAULT
    )
      throw Error("Upload review requires the Cairn parent process")
    const FP = Ci.nsIFilePicker
    const contract = "@mozilla.org/filepicker;1"
    const manager = Components.manager
    const registrar = manager.QueryInterface(Ci.nsIComponentRegistrar)
    const original = registrar.contractIDToCID(contract)
    const replacement = Services.uuid.generateUUID()
    // Gecko's platform manifests register a separate parent-process picker.
    // Only replace the public selector used by FilePickerParent. For older
    // builds without the parent contract, capture its original factory first.
    const nativeFactory =
      Cc["@mozilla.org/parent/filepicker;1"] ?? manager.getClassObject?.(original, Ci.nsIFactory)
    if (!nativeFactory) throw Error("This Firefox build cannot provide a native file picker for review")
    const createNative = () => nativeFactory.createInstance(FP)
    let pending = null
    let serial = 0
    let closed = false

    function identify(context) {
      try {
        if (!context || context.parent || context.isDiscarded) return null
        const tab = tabForContext(context)
        const current = context.currentWindowGlobal
        if (
          !tab ||
          !Number.isSafeInteger(tab.id) ||
          !Number.isSafeInteger(tab.revision) ||
          tab.visible === false ||
          tab.blocked ||
          tab.downloading ||
          tab.browser.isConnected === false ||
          tab.browser.webProgress?.isLoadingDocument ||
          tab.browser.browsingContext !== context ||
          !current?.innerWindowId
        )
          return null
        const url = tab.browser.currentURI.spec
        const origin = CairnPolicy.origin(url)
        if (!origin || current.documentPrincipal?.originNoSuffix !== origin) return null
        return { context, id: tab.id, revision: tab.revision, inner: current.innerWindowId, url, origin }
      } catch {
        return null
      }
    }

    function stillCurrent(request) {
      const now = identify(request.context)
      return (
        !closed &&
        pending === request &&
        !!now &&
        now.id === request.id &&
        now.revision === request.revision &&
        now.inner === request.inner &&
        now.url === request.url
      )
    }

    function reply(callback, result) {
      if (typeof callback === "function") callback(result)
      else callback.done(result)
    }

    function finish(request, file = null) {
      if (request !== pending) return
      pending = null
      request.picker.selected = file
      reply(request.callback, file ? FP.returnOK : FP.returnCancel)
    }

    async function selected(request, status) {
      if (request !== pending) return
      try {
        if (status !== FP.returnOK || !stillCurrent(request)) return finish(request)
        const file = request.picker.native.file
        if (!file || !PathUtils.isAbsolute(file.path) || !file.isFile() || file.isSymlink()) {
          notice("Choose one regular file for review.")
          return finish(request)
        }
        request.source = file
        const id = await send(["upload", request.id, request.revision, request.url, request.token, file.path])
        if (!Number.isSafeInteger(id) || id <= 0 || !stillCurrent(request)) return finish(request)
        request.accepted = true
      } catch {
        finish(request)
      }
    }

    function handle(effect) {
      if (effect[0] === "cancel-upload") {
        if (pending && pending.token === effect[1]) finish(pending)
        return true
      }
      if (effect[0] !== "share") return false
      const [, id, revision, url, token, path] = effect
      const request = pending
      if (!request || token !== request.token) return true
      let file = null
      try {
        if (
          request.accepted &&
          id === request.id &&
          revision === request.revision &&
          url === request.url &&
          stillCurrent(request) &&
          typeof path === "string" &&
          PathUtils.isAbsolute(path)
        ) {
          const copy = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile)
          copy.initWithPath(path)
          if (copy.isFile() && !copy.isSymlink() && !copy.equals(request.source)) file = copy
        }
      } catch {
        // A stale path or a destroyed tab must never fall back to the original.
      }
      finish(request, file)
      if (!file) notice("The file or recipient changed. No file was shared.")
      return true
    }

    class Picker {
      QueryInterface = ChromeUtils.generateQI(["nsIFilePicker"])
      native = createNative()
      selected = null
      chrome = false
      request = null
      opened = false

      init(context, title, mode, global) {
        this.chrome = !!context && context === window.browsingContext
        this.mode = mode
        if (this.chrome) {
          this.native.init(context, title, mode, global ?? null)
        } else if (mode === FP.modeOpen || mode === FP.modeOpenMultiple) {
          this.request = identify(context)
          if (!this.request) return
          // Always ask for a single file, even for a multiple-capable input.
          // Never pass a page's default path, title or filters to the dialog.
          this.native.init(context, "Review one file for " + this.request.origin, FP.modeOpen)
          this.native.appendFilters(FP.filterAll)
          this.native.okButtonLabel = "Review"
        } else return
        this.native.addToRecentDocs = false
      }

      open(callback) {
        if (closed || this.opened || (!this.chrome && (!this.request || pending))) {
          Services.tm.dispatchToMainThread(() => reply(callback, FP.returnCancel))
          return
        }
        this.opened = true
        if (this.chrome) {
          this.native.open(callback)
          return
        }
        const request = { ...this.request, picker: this, callback, token: ++serial, accepted: false }
        pending = request
        if (!stillCurrent(request)) return finish(request)
        try {
          this.native.open((result) => selected(request, result))
        } catch {
          finish(request)
        }
      }

      get file() {
        return this.chrome ? this.native.file : this.selected
      }
      get fileURL() {
        if (this.chrome) return this.native.fileURL
        return this.selected && Services.io.newFileURI(this.selected)
      }
      get files() {
        if (this.chrome) return this.native.files
        // XPConnect wraps a JS iterator as an nsISimpleEnumerator. Capture the
        // selection now, so an earlier iterator cannot see a later release.
        return (this.selected ? [this.selected] : []).values()
      }
      get domFileOrDirectory() {
        return this.chrome ? this.native.domFileOrDirectory : null
      }
      get domFileOrDirectoryEnumerator() {
        return this.chrome ? this.native.domFileOrDirectoryEnumerator : null
      }
      get domFilesInWebKitDirectory() {
        return this.chrome ? this.native.domFilesInWebKitDirectory : null
      }
      get addToRecentDocs() {
        return false
      }
      set addToRecentDocs(_) {}
      appendFilters(mask) {
        if (this.chrome) this.native.appendFilters(mask)
      }
      appendFilter(name, filter) {
        if (this.chrome) this.native.appendFilter(name, filter)
      }
      appendRawFilter(filter) {
        if (this.chrome) this.native.appendRawFilter(filter)
      }
      isModeSupported(mode) {
        return this.native.isModeSupported(mode)
      }
    }
    for (const name of [
      "defaultString",
      "defaultExtension",
      "filterIndex",
      "displayDirectory",
      "displaySpecialDirectory",
      "okButtonLabel",
      "capture",
    ]) {
      Object.defineProperty(Picker.prototype, name, {
        get() {
          return this.native[name]
        },
        set(value) {
          if (this.chrome) this.native[name] = value
        },
      })
    }

    const factory = {
      QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
      createInstance(iid) {
        return new Picker().QueryInterface(iid)
      },
    }
    function reset() {
      if (pending) finish(pending)
    }
    function close() {
      if (closed) return
      closed = true
      try {
        reset()
      } finally {
        registrar.unregisterFactory(replacement, factory)
        registrar.registerFactory(original, "", contract, null)
      }
    }
    // Refuse to launch web views if either half of the delegation is unavailable.
    if (!window.browsingContext || !original || !createNative()) throw Error("No native file picker")
    registrar.registerFactory(replacement, "Cairn upload review", contract, factory)
    try {
      if (!registrar.contractIDToCID(contract).equals(replacement) || !Cc[contract].createInstance(FP))
        throw Error("Could not activate upload review")
    } catch (error) {
      close()
      throw error
    }
    return Object.freeze({ handle, reset, close })
  }
  return Object.freeze({ install })
})()
