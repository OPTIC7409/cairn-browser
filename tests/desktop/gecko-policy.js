// Test-only XUL helper. Run inside a disposable -app test window with an
// attached, empty remote <browser>. The production application never loads it.
async function checkGeckoPolicy(browser) {
  const base = "https://cairn-policy.invalid/"
  const tab = { id: 1, revision: 1, browser }
  const events = []
  const grants = {}
  let delivered = 0
  let protectedResponses = 0
  let resources = 0
  let connections = 0
  const check = (condition, message) => {
    if (!condition) throw new Error(message)
  }
  const context = browser.browsingContext
  check(browser.isRemoteBrowser, "Missing remote page process")
  check(context.useRemoteSubframes, "Site isolation unavailable")
  check(context.originAttributes.privateBrowsingId === 1, "Missing private browsing")
  check(
    context.originAttributes.userContextId === Number(browser.getAttribute("usercontextid")),
    "Website storage compartment mismatch",
  )
  check(browser.currentURI?.spec === "about:blank", "A blank fixture browser is required")
  const offline = Services.io.offline
  const manage = Services.io.manageOfflineStatus
  const interceptPref = "dom.serviceWorkers.enabled"
  const previous = Services.prefs.getBoolPref(interceptPref, true)
  const hadOverride = Services.prefs.prefHasUserValue(interceptPref)
  const topics = ["http-on-modify-request", "http-on-before-connect"]
  const guard = {
    observe(subject, topic) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel)
      const info = channel.loadInfo
      const context = info.targetBrowsingContext ?? info.browsingContext ?? info.associatedBrowsingContext
      if (context?.top?.embedderElement !== browser) return
      const address = channel.URI.spec
      if (
        topic === "http-on-before-connect" ||
        ![base + "strict", base + "grant", base + "asset"].includes(address)
      ) {
        connections++
        channel.cancel(Cr.NS_BINDING_ABORTED)
        return
      }

      // Supply the response directly to Gecko. No test certificate, localhost
      // listener, external DNS record or live website is required.
      const prior = channel.notificationCallbacks
      const asset = address === base + "asset"
      const grant = address === base + "grant"
      channel.notificationCallbacks = {
        QueryInterface: ChromeUtils.generateQI(["nsIInterfaceRequestor", "nsINetworkInterceptController"]),
        getInterface(iid) {
          if (iid.equals(Ci.nsINetworkInterceptController)) return this
          if (prior) return prior.getInterface(iid)
          throw Cr.NS_ERROR_NO_INTERFACE
        },
        shouldPrepareForIntercept(uri) {
          return uri.spec === address
        },
        channelIntercepted(intercepted) {
          try {
            const body = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream)
            const title = grant ? "Second document" : "Strict document"
            const html =
              "<!doctype html><title>" +
              title +
              "</title>" +
              "<script>fetch('/asset').then(r => r.text()).then(text => document.title = text)</script>"
            body.setByteStringData(asset ? "Script allowed" : html)
            intercepted.synthesizeStatus(200, "OK")
            intercepted.synthesizeHeader("Content-Type", asset ? "text/plain" : "text/html")
            intercepted.synthesizeHeader("Cache-Control", "no-store")
            if (!asset) intercepted.synthesizeHeader("Content-Security-Policy", "base-uri 'none'")
            intercepted.startSynthesizedResponse(body, null, null, "", false)
            // Gecko's synthesized channel skips HTTP response observers. Pass
            // its actual response to the same registered observers as a normal
            // load and check both the original policy and Cairn's addition.
            const response = intercepted.channel.QueryInterface(Ci.nsIHttpChannel)
            Services.obs.notifyObservers(response, "http-on-examine-response")
            if (asset) resources++
            else {
              const policy = response.getResponseHeader("Content-Security-Policy")
              const sandbox =
                "sandbox allow-same-origin allow-forms allow-downloads" + (grant ? " allow-scripts;" : ";")
              if (
                policy.includes("base-uri 'none'") &&
                policy.includes(sandbox) &&
                !policy.includes("allow-popups") &&
                policy.includes("worker-src 'none'") &&
                policy.includes("script-src 'none'") === !grant &&
                browser.browsingContext.allowJavascript === grant
              )
                protectedResponses++
              delivered++
            }
            intercepted.finishSynthesizedResponse()
          } catch (error) {
            events.push("fixture-" + error.name)
            intercepted.cancelInterception(Cr.NS_BINDING_ABORTED)
          }
        },
      }
    },
  }
  async function load(path, expected) {
    const address = base + path
    const allowed = path === "grant"
    if (allowed) grants[base.slice(0, -1)] = { scripts: true, assets: false }
    browser.browsingContext.allowJavascript = false
    browser.loadURI(Services.io.newURI(address), {
      triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
    })
    for (let attempt = 0; attempt < 60; attempt++) {
      if (
        browser.currentURI?.spec === address &&
        !browser.webProgress.isLoadingDocument &&
        browser.contentTitle === expected
      )
        return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const trace = JSON.stringify({
      events,
      delivered,
      protectedResponses,
      resources,
      connections,
      scheme: browser.currentURI?.scheme,
      loading: browser.webProgress.isLoadingDocument,
      scriptAllowed: browser.browsingContext?.allowJavascript,
      expectedTitle: browser.contentTitle === expected,
    })
    throw new Error("Unexpected " + path + " fixture result " + trace)
  }

  let dispose
  try {
    Services.io.manageOfflineStatus = false
    Services.io.offline = true
    for (const topic of topics) Services.obs.addObserver(guard, topic)
    check(Services.io.offline, "The fixture must be offline")
    // Gecko's HttpBaseChannel::ShouldIntercept requires this hook even for
    // programmatically synthesized test data. No worker is installed, and
    // production continues to have service workers disabled.
    if (!previous) Services.prefs.setBoolPref(interceptPref, true)
    dispose = CairnPolicy.install({
      tabs: () => [tab],
      permissions: () => grants,
      blocked: (_, reason) => events.push(reason),
      request: async (owner, url, kind, source, details) => {
        const valid =
          owner === tab && kind === "mainFrame" && details.method === "GET" && url.startsWith(base)
        events.push(valid ? url.slice(base.length) : "invalid")
        return { allow: valid }
      },
    })
    await load("strict", "Strict document")
    await load("grant", "Script allowed")
    check(events.join(",") === "strict,grant", "Unexpected navigation decisions")
    check(delivered === 2 && resources === 1 && connections === 0, "Local fixture isolation failed")
    check(protectedResponses === 2, "Missing document policy or site CSP")
    return {
      remote: true,
      private: true,
      fission: true,
      documents: delivered,
      protectedResponses,
      resources,
      connections,
    }
  } finally {
    if (!previous) {
      if (hadOverride) Services.prefs.setBoolPref(interceptPref, previous)
      else Services.prefs.clearUserPref(interceptPref)
    }
    dispose?.()
    for (const topic of topics) Services.obs.removeObserver(guard, topic)
    browser.browsingContext.allowJavascript = false
    Services.io.offline = offline
    Services.io.manageOfflineStatus = manage
  }
}
