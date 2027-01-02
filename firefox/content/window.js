// Privileged Firefox chrome. Only the local shell receives this message port.
// Website actors have a separate, narrowly scoped path for links and focus.
var Cairn = (() => {
  "use strict"
  const shellURL = "chrome://cairn/content/shell.html"
  const tabs = new Map()
  let frame, port, controller, policy, files, started, timeout, poll
  let closed = false
  let shellReady = false
  const ready = new Promise((resolve) => {
    started = resolve
  })

  const host = {
    tabs,
    ready,
    state: null,
    send: (message) => controller.send(message),
    cancel: (tab) => policy?.cancel(tab),
    tabForContext(context) {
      if (!context || context.parent) return null
      for (const tab of tabs.values()) if (tab.browser.browsingContext === context) return tab
      return null
    },
    notice: (value) => post(["notice", value]),
    pageEvent(tab, name, data) {
      if (!closed && tabs.get(tab.id) === tab) dispatch([name, tab.id, tab.revision, data])
    },
    async link(tab, url, newTab, download) {
      if (closed || !tab.visible || tabs.get(tab.id) !== tab) return
      const source = tab.browser.currentURI?.spec
      if (!CairnPolicy.origin(source)) return
      if (host.state.id !== tab.id) await host.send(["focus", tab.id, tab.revision])
      if (host.state.id !== tab.id || tabs.get(tab.id) !== tab || tab.browser.currentURI?.spec !== source)
        return
      const result = await host.send([
        "request",
        tab.id,
        tab.revision,
        url,
        "mainFrame",
        source,
        newTab ? "new" : "link",
        download,
      ])
      if (result?.allow && tabs.get(tab.id) === tab && tab.browser.currentURI?.spec === source)
        CairnPages.open(host, tab.id, tab.revision, url, host.state.zoom, download)
    },
  }

  function post(message) {
    if (shellReady && !closed) port.postMessage(JSON.stringify(message))
  }
  function dispatch(msg) {
    if (!closed) host.send(msg).catch(fail)
  }
  function shutdown() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearTimeout(poll)
    for (const tab of tabs.values()) CairnPages.close(host, tab)
    try {
      files?.close()
    } catch {}
    try {
      policy?.()
    } catch {}
    try {
      ChromeUtils.unregisterWindowActor("CairnPage")
    } catch {}
    port?.close()
    controller?.close()
    started(false)
  }
  function fail(error) {
    if (closed) return
    shutdown()
    document.getElementById("failure").hidden = false
    // Avoid disclosing paths, web addresses or input in the window.
    document.getElementById("reason").textContent =
      "The Firefox runtime or Cairn’s privacy controls could not start. Close Cairn and check the installation."
    console.error(
      "Cairn startup or controller failure",
      error?.name,
      error?.fileName?.split("/").pop(),
      error?.lineNumber,
    )
  }
  function checkIsolation() {
    // Use blank remote frames only. Never inspect cookies from a user page.
    const probes = []
    try {
      const base = 0x30000000
      for (const id of [base, base, base + 1, base + 2]) probes.push(CairnPages.element(id))
      const contexts = probes.map((b) => b.browsingContext)
      const keys = contexts.map((b) => b.originAttributes.userContextId)
      const passed =
        contexts.every((b) => b.originAttributes.privateBrowsingId === 1 && b.useRemoteSubframes) &&
        contexts.every((b) => !b.allowJavascript) &&
        keys[0] === keys[1] &&
        new Set(keys).size === 3 &&
        frame.contentDocument.nodePrincipal.isNullPrincipal &&
        probes.every((b) => b.isRemoteBrowser && b !== frame)
      post(["result", passed ? "passed" : "One or more isolation checks failed."])
    } catch {
      post(["result", "The browser could not verify tab isolation."])
    } finally {
      for (const b of probes) b.remove()
    }
  }
  function effect([name, ...args]) {
    switch (name) {
      case "open":
        CairnPages.open(host, ...args)
        break
      case "page":
        CairnPages.action(host, ...args)
        break
      case "focus":
        frame.focus()
        post([name, ...args])
        break
      case "shell":
        frame.focus()
        break
      case "preview":
      case "submitted":
      case "notice":
        post([name, ...args])
        break
      case "reset":
        files.reset()
        frame.focus()
        post(["focus", "search"])
        break
      case "check":
        checkIsolation()
        break
      default:
        files.handle([name, ...args])
    }
  }
  function receive({ state, effects }) {
    if (closed) return
    if (state) {
      host.state = state
      CairnPages.arrange(host)
      post(["state", state])
      if (shellReady) started(true)
    }
    for (const event of effects) effect(event)
    if (state) {
      files.sync(state)
      clearTimeout(poll)
      if (["scanning", "releasing"].includes(state.files.current?.phase)) poll = setTimeout(pollFile, 120)
    }
  }
  async function pollFile() {
    if (closed) return
    try {
      await host.send(["poll"])
      clearTimeout(poll)
      if (["scanning", "releasing"].includes(host.state.files.current?.phase))
        poll = setTimeout(pollFile, 120)
    } catch (e) {
      fail(e)
    }
  }

  const keys = {
    KeyT: "new",
    KeyW: "close",
    KeyF: "find",
    KeyL: "location",
    KeyR: "reload",
    BracketLeft: "back",
    BracketRight: "forward",
    Period: "stop",
    Equal: "in",
    Minus: "out",
    Digit0: "actual",
    NumpadAdd: "in",
    NumpadSubtract: "out",
    Slash: "shortcuts",
    Comma: "protections",
    Tab: "next",
  }
  const shifted = {
    KeyT: "isolated",
    KeyJ: "downloads",
    KeyH: "home",
    KeyD: "split",
    KeyL: "edit",
    KeyK: "reset",
    BracketLeft: "previous",
    BracketRight: "next",
    Tab: "previous",
    Equal: "in",
    Slash: "shortcuts",
  }
  function shortcut(event) {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || !shellReady) return
    const accel = event.ctrlKey || (Services.appinfo.OS === "Darwin" && event.metaKey)
    if (
      accel &&
      !event.altKey &&
      !event.shiftKey &&
      event.code === "KeyQ" &&
      Services.appinfo.OS !== "WINNT"
    ) {
      event.preventDefault()
      event.stopPropagation()
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit)
      return
    }
    let action
    if (accel && !event.altKey) action = (event.shiftKey ? shifted : keys)[event.code]
    else if (event.altKey && !accel) action = { ArrowLeft: "back", ArrowRight: "forward" }[event.code]
    else if (!accel && !event.altKey) action = { F5: "reload", F6: "location" }[event.code]
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat || action === "in" || action === "out") dispatch(["ui", [action, ""]])
  }
  function resize() {
    if (shellReady) dispatch(["resize", frame.clientWidth, frame.clientHeight])
  }

  function receiveUI({ data }) {
    if (closed || typeof data !== "string" || data.length > 128 * 1024) return
    if (!shellReady && data === "ready") {
      shellReady = true
      clearTimeout(timeout)
      resize()
      return
    }
    if (!shellReady) return
    let command
    try {
      command = JSON.parse(data)
    } catch {
      return
    }
    if (!Array.isArray(command) || typeof command[0] !== "string" || typeof command[1] !== "string") return
    dispatch(["ui", command])
  }

  async function start() {
    frame = document.getElementById("shell")
    timeout = setTimeout(() => fail(Error("Desktop startup timed out")), 20000)
    controller = await CairnCore.connect(receive, fail)
    if (closed) {
      controller.close()
      return
    }
    CairnPages.installActor()
    files = CairnFiles.install(host)
    policy = CairnPolicy.install({
      tabs: () => tabs.values(),
      permissions: () => host.state?.permissions ?? {},
      request(tab, url, kind, source, { method, redirect }) {
        if (closed || tabs.get(tab.id) !== tab) return { allow: false }
        // Actor reviews ordinary links first. Also cover browser-initiated GETs
        // without an address-bar, history or redirect decision.
        const expected = tab.expected && tab.expected.split("#", 1)[0] === url.split("#", 1)[0]
        if (!expected && !redirect) tab.forceDownload = false
        const review =
          method === "GET" &&
          !redirect &&
          !tab.history &&
          !expected &&
          CairnPolicy.origin(source) &&
          CairnPolicy.origin(source) !== CairnPolicy.origin(url)
        tab.expected = null
        tab.history = false
        tab.downloading = false
        return host.send(["request", tab.id, tab.revision, url, kind, source, review ? "link" : ""])
      },
      blocked(tab, reason) {
        if (tab.lastBlocked !== reason) host.pageEvent(tab, "blocked", reason)
        tab.lastBlocked = reason
      },
      download: files.download,
    })
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = receiveUI
    window.addEventListener("resize", resize)
    window.addEventListener("keydown", shortcut, true)
    frame.setAttribute("src", shellURL)
    // Sandboxed chrome documents have an opaque principal. Wait for this exact
    // bundled document before transferring its unforgeable end of the pipe.
    while (
      !closed &&
      (frame.contentDocument?.documentURI !== shellURL || frame.contentDocument.readyState !== "complete")
    )
      await new Promise((resolve) => setTimeout(resolve, 20))
    if (closed) return
    if (!frame.contentDocument.nodePrincipal.isNullPrincipal) throw Error("Unexpected shell principal")
    frame.contentWindow.addEventListener("keydown", shortcut, true)
    frame.contentWindow.postMessage("cairn-shell", "*", [channel.port2])
    frame.addEventListener("load", () => {
      if (frame.contentDocument?.documentURI !== shellURL) fail(Error("Shell replaced"))
    })
  }
  host.start = start
  window.addEventListener("load", () => host.start().catch(fail), { once: true })
  window.addEventListener(
    "unload",
    () => {
      shutdown()
      // Closing Cairn's only window must also end the profile on macOS.
      if (!Services.startup.shuttingDown) Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit)
    },
    { once: true },
  )
  return host
})()
