// An in-memory HTTP response exercises Gecko's real external-helper handoff,
// the asynchronous stream saver, and the Rust review and discard flow.
async function checkGeckoDownloads(host) {
  const attachment = await checkOneDownload(host, false)
  const inline = await checkOneDownload(host, true)
  return {
    ...attachment,
    inlinePdf: true,
    documents: attachment.documents + inline.documents,
    connections: attachment.connections + inline.connections,
  }
}
async function checkOneDownload(host, inline) {
  const check = (ok, why) => {
    if (!ok) throw Error(why)
  }
  const address = "https://cairn-download.invalid/sample.txt"
  const bytes = "Cairn download review.\n"
  const expected = "c4a3e8b2ab696023650fd357fb112b99e5f91baa072cf55fb9780b4d2aa31e2e"
  const trace = { documents: 0, connections: 0, headers: false }
  const enabled = "dom.serviceWorkers.enabled"
  const original = Services.prefs.getBoolPref(enabled, true)
  const modified = Services.prefs.prefHasUserValue(enabled)
  const ui = (name, value = "") => host.send(["ui", [name, value]])
  const guard = {
    observe(subject, topic) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel)
      const info = channel.loadInfo
      const context = info.targetBrowsingContext ?? info.browsingContext
      if (!context?.isContent && !info.loadingPrincipal?.isContentPrincipal) return
      if (
        topic === "http-on-before-connect" ||
        channel.URI.spec !== address ||
        context?.top?.embedderElement !== host.tabs.get(host.state.id)?.browser ||
        info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT
      ) {
        trace.connections++
        channel.cancel(Cr.NS_BINDING_ABORTED)
        return
      }
      const prior = channel.notificationCallbacks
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
            body.setByteStringData(bytes)
            intercepted.synthesizeStatus(200, "OK")
            intercepted.synthesizeHeader(
              "Content-Type",
              inline ? "application/pdf" : "application/octet-stream",
            )
            intercepted.synthesizeHeader(
              "Content-Disposition",
              (inline ? "inline" : "attachment") + '; filename="sample.txt"',
            )
            intercepted.synthesizeHeader("Content-Length", String(bytes.length))
            intercepted.startSynthesizedResponse(body, null, null, "", false)
            // Synthetic channels skip network response observers. Deliver
            // the same observer notification with Gecko's real channel.
            const response = intercepted.channel.QueryInterface(Ci.nsIHttpChannel)
            trace.headers = response.responseStatus === 200
            Services.obs.notifyObservers(response, "http-on-examine-response")
            intercepted.finishSynthesizedResponse()
            trace.documents++
          } catch (error) {
            trace.failure = error.name + " " + error.lineNumber
            intercepted.cancelInterception(Cr.NS_BINDING_ABORTED)
          }
        },
      }
    },
  }
  check(Services.io.offline && host.state.home, "Private offline session required")
  const topics = ["http-on-modify-request", "http-on-before-connect"]
  try {
    for (const topic of topics) Services.obs.addObserver(guard, topic)
    if (!original) Services.prefs.setBoolPref(enabled, true)
    await ui("go", address)
    for (let n = 0; n < 180; n++) {
      const phase = host.state.files.current?.phase
      if (phase === "review" || phase === "error" || trace.failure) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const file = host.state.files.current
    trace.phase = file?.phase
    trace.blocked = host.state.activity
    trace.error = !!host.state.error
    check(
      trace.documents === 1 && trace.connections === 0 && trace.headers && file?.phase === "review",
      "No " + (inline ? "PDF" : "attachment") + " download review " + JSON.stringify(trace),
    )
    check(
      !file.upload &&
        file.origin === "https://cairn-download.invalid" &&
        file.name === "sample.txt" &&
        file.report.digest === expected &&
        file.report.size === bytes.length,
      "Wrong reviewed file",
    )
    check(host.state.panel === "downloads" && !host.state.loading, "Download did not restore navigation")
    await ui("file-delete", String(file.id))
    check(!host.state.files.current, "Discard failed")
    return {
      bytes: bytes.length,
      digest: true,
      discard: true,
      documents: trace.documents,
      connections: trace.connections,
    }
  } finally {
    for (const topic of topics) Services.obs.removeObserver(guard, topic)
    if (!original) {
      if (modified) Services.prefs.setBoolPref(enabled, original)
      else Services.prefs.clearUserPref(enabled)
    }
    await ui("reset")
  }
}
