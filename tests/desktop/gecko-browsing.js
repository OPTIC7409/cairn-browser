// Test-only helper for a disposable -app window. The actual host, HTTP
// observers and Rust controller must already be running in this window.
async function checkGeckoBrowsing(host) {
  const source = "https://cairn-source.invalid"
  const start = source + "/read"
  const isolated = source + "/isolated"
  const ordinary = source + "/ordinary"
  const fresh = source + "/fresh"
  const other = "https://cairn-destination.invalid"
  const raw = other + "/article?utm_source=fixture&id=47&fbclid=fixture"
  const clean = other + "/article?id=47"
  const stats = { documents: 0, protectedResponses: 0, requests: 0, pages: 0, connections: 0, actor: false }
  const check = (ok, reason) => {
    if (!ok) throw Error(reason)
  }
  const ui = (action, value = "") => host.send(["ui", [action, value]])
  const active = () => host.tabs.get(host.state.id)
  const current = () => host.state.tabs.find((t) => t.id === host.state.id)
  const compartment = () => {
    const context = active().browser.browsingContext
    const attrs = context.originAttributes
    check(
      context.useRemoteSubframes && attrs.privateBrowsingId === 1 && attrs.userContextId > 0,
      "Fixture left private or isolated browsing",
    )
    return attrs.userContextId
  }
  async function until(condition, reason) {
    for (let i = 0; i < 100; i++) {
      if (condition()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const trace = {
      ...stats,
      loading: host.state.loading,
      ready: current()?.ready,
      revision: current()?.revision,
      error: !!host.state.error,
      scripts: host.state.scripts,
      scriptAllowed: active()?.browser?.browsingContext?.allowJavascript,
      fixtureResult: /^Fixture (storage|cookie|error)$/.test(current()?.title) ? current().title : undefined,
    }
    throw Error(reason + " " + JSON.stringify(trace))
  }
  await host.ready
  check(
    host.state.home && host.state.tabs.length === 1 && !Object.keys(host.state.permissions).length,
    "A fresh test session is required",
  )
  const { id } = host.state
  const originalSend = host.send
  const ownSend = Object.hasOwn(host, "send")
  const offline = Services.io.offline
  const manage = Services.io.manageOfflineStatus
  const pref = "dom.serviceWorkers.enabled"
  const previous = Services.prefs.getBoolPref(pref, true)
  const hadOverride = Services.prefs.prefHasUserValue(pref)
  const registered = []
  let expected = start
  // Only this disposable private .invalid origin ever sees these values.
  // Keep the markers in the old compartment while checking isolation and
  // reset. No real site, account, saved cookie or normal profile is involved.
  const testScript = `
    try {
      const key = "cairn_fixture"
      const cookie = key + "=ordinary"
      const attrs = "; Path=/; SameSite=Strict; Secure"
      if (location.pathname === "/read") {
        localStorage.setItem(key, "ordinary")
        document.cookie = cookie + attrs
        document.title = "Fixture script"
      } else if (["/isolated", "/ordinary", "/fresh"].includes(location.pathname)) {
        const shared = location.pathname === "/ordinary"
        const stored = localStorage.getItem(key)
        const signedIn = document.cookie.split("; ").includes(cookie)
        if (stored !== (shared ? "ordinary" : null)) document.title = "Fixture storage"
        else if (signedIn !== shared) document.title = "Fixture cookie"
        else if (location.pathname === "/fresh") document.title = "Fixture reset"
        else document.title = shared ? "Fixture shared" : "Fixture isolated"
      } else document.title = "Fixture script"
    } catch {
      document.title = "Fixture error"
    }
  `
  const guard = {
    observe(subject, topic) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel)
      const info = channel.loadInfo
      const context = info.targetBrowsingContext ?? info.browsingContext
      if (!context?.isContent && !info.loadingPrincipal?.isContentPrincipal) return
      if (
        topic === "http-on-before-connect" ||
        channel.URI.spec !== expected ||
        context?.top?.embedderElement !== active()?.browser ||
        info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT
      ) {
        stats.connections++
        channel.cancel(Cr.NS_BINDING_ABORTED)
        return
      }
      const prior = channel.notificationCallbacks
      const title = expected === clean ? "Fixture destination" : "Fixture source"
      const link =
        expected === start
          ? '<a style="position:fixed;inset:0" href="' + raw.replaceAll("&", "&amp;") + '">Visit</a>'
          : ""
      channel.notificationCallbacks = {
        QueryInterface: ChromeUtils.generateQI(["nsIInterfaceRequestor", "nsINetworkInterceptController"]),
        getInterface(iid) {
          if (iid.equals(Ci.nsINetworkInterceptController)) return this
          if (prior) return prior.getInterface(iid)
          throw Cr.NS_ERROR_NO_INTERFACE
        },
        shouldPrepareForIntercept(uri) {
          return uri.spec === expected
        },
        channelIntercepted(intercepted) {
          const body = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream)
          body.setByteStringData(
            "<!doctype html><title>" + title + "</title>" + link + "<script>" + testScript + "</script>",
          )
          intercepted.synthesizeStatus(200, "OK")
          intercepted.synthesizeHeader("Content-Type", "text/html")
          intercepted.synthesizeHeader("Cache-Control", "no-store")
          intercepted.startSynthesizedResponse(body, null, null, "", false)
          // Synthetic responses normally skip Gecko's HTTP observer service.
          const response = intercepted.channel.QueryInterface(Ci.nsIHttpChannel)
          Services.obs.notifyObservers(response, "http-on-examine-response")
          // Inspect the actual policy instead of attempting to open a window.
          const csp = response.getResponseHeader("Content-Security-Policy")
          const sandbox =
            "sandbox allow-same-origin allow-forms allow-downloads" +
            (host.state.scripts ? " allow-scripts;" : ";")
          if (
            csp.includes(sandbox) &&
            !csp.includes("allow-popups") &&
            csp.includes("script-src 'none'") === !host.state.scripts
          )
            stats.protectedResponses++
          intercepted.finishSynthesizedResponse()
          stats.documents++
        },
      }
    },
  }
  async function committed(title, count) {
    await until(
      () =>
        stats.documents === count &&
        current()?.ready &&
        current().title === title &&
        !host.state.loading &&
        host.state.url === expected &&
        active()?.browser?.currentURI?.spec === expected,
      "Missing Gecko document or controller commit for " + title,
    )
    check(stats.requests === count && stats.pages >= count, "Missing controller request or page event")
    check(stats.protectedResponses === count, "Missing document sandbox or script policy")
    check(stats.connections === 0, "Unexpected HTTP activity")
  }
  async function reset() {
    const previous = host.state
    await ui("reset")
    await until(
      () =>
        host.state.session !== previous.session &&
        host.state.id !== previous.id &&
        host.state.tabs.length === 1 &&
        host.state.home &&
        host.tabs.size === 0 &&
        !Object.keys(host.state.permissions).length,
      "Reset did not clear the test session",
    )
  }
  async function clickSource() {
    // Exercise the real child and parent window actors. Send a test event
    // inside this XUL window only, without moving the system pointer.
    const tab = active()
    const browser = tab.browser
    const originalLink = host.link
    try {
      host.link = function (owner, url, newTab, download) {
        stats.actor = owner === tab && url === raw && !newTab && !download
        return originalLink.call(host, owner, url, newTab, download)
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const rect = browser.getBoundingClientRect()
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      check(document.elementFromPoint(x, y) === browser, "Source page is not visible")
      for (const type of ["mousedown", "mouseup"]) {
        if (typeof window.synthesizeMouseEvent === "function")
          window.synthesizeMouseEvent(type, x, y, { button: 0, clickCount: 1 })
        else window.windowUtils.sendMouseEvent(type, x, y, 0, 1, 0)
      }
      await until(() => host.state.panel === "review", "Missing cross-origin review")
      check(stats.actor, "Cross-origin click did not reach the site actor")
    } finally {
      host.link = originalLink
    }
  }

  let started = false
  try {
    Services.io.manageOfflineStatus = false
    Services.io.offline = true
    check(Services.io.offline, "This fixture must run offline")
    for (const topic of ["http-on-modify-request", "http-on-before-connect"]) {
      Services.obs.addObserver(guard, topic)
      registered.push(topic)
    }
    // The native interception hook requires this pref. No worker is installed.
    if (!previous) Services.prefs.setBoolPref(pref, true)
    host.send = function (message, ...args) {
      if (message[1] === host.state.id) {
        if (message[0] === "request" && message[3] === expected && message[4] === "mainFrame")
          stats.requests++
        if (message[0] === "page" && message[3]?.url === expected) stats.pages++
      }
      return originalSend.call(host, message, ...args)
    }
    started = true
    await ui("go", start)
    await committed("Fixture source", 1)
    const revision = current().revision
    check(!host.state.scripts && !host.state.assets, "Unexpected initial origin permissions")
    await ui("scripts", source)
    await committed("Fixture script", 2)
    check(
      current().revision > revision && host.state.permissions[source]?.scripts && !host.state.assets,
      "Grant did not replace the view with an origin-specific exception",
    )
    const sharedContext = compartment()
    expected = isolated
    await ui("isolated")
    await ui("go", isolated)
    await committed("Fixture isolated", 3)
    check(host.state.isolated && compartment() !== sharedContext, "Isolated tab reused the ordinary context")
    expected = ordinary
    await ui("new")
    await ui("go", ordinary)
    await committed("Fixture shared", 4)
    check(
      !host.state.isolated && compartment() === sharedContext && host.tabs.size === 3,
      "Ordinary tabs did not share their private context",
    )
    expected = start
    await ui("select", String(id))
    await until(() => host.state.id === id && active()?.visible, "Source tab did not reactivate")

    await clickSource()
    const review = host.state.review
    check(
      review?.source === source &&
        review.origin === other &&
        review.url === clean &&
        review.stripped === 2 &&
        !review.newTab &&
        !review.download,
      "Unexpected destination or tracking fields",
    )
    check(
      host.state.url === start && active().browser.currentURI.spec === start && stats.documents === 4,
      "The destination opened before approval",
    )
    expected = clean
    await ui("follow", "same")
    await committed("Fixture destination", 5)
    check(!host.state.review && !host.state.scripts, "A grant followed a cross-origin navigation")
    await reset()
    expected = fresh
    await ui("go", fresh)
    await committed("Fixture source", 6)
    check(!host.state.scripts && compartment() !== sharedContext, "Reset reused the prior context")
    await ui("scripts", source)
    await committed("Fixture reset", 7)
    await reset()
    started = false
    return {
      ...stats,
      storage: true,
      cookies: true,
      isolated: true,
      reviewed: true,
      stripped: review.stripped,
      reset: true,
    }
  } finally {
    try {
      if (started) await ui("reset")
    } finally {
      if (ownSend) host.send = originalSend
      else delete host.send
      if (!previous) {
        if (hadOverride) Services.prefs.setBoolPref(pref, previous)
        else Services.prefs.clearUserPref(pref)
      }
      for (const topic of registered) Services.obs.removeObserver(guard, topic)
      Services.io.offline = offline
      Services.io.manageOfflineStatus = manage
    }
  }
}
