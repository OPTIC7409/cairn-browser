// This script runs in Cairn's chrome window. Never load it into site content.
// Use Gecko's request identity and principal, not a referrer supplied by a page.
var CairnPolicy = (() => {
  "use strict"
  const DENY = Object.freeze({ scripts: false, assets: false })

  function origin(raw, socket = false) {
    if (
      typeof raw !== "string" ||
      raw.length > 16384 ||
      /[\x00-\x20\x7f-\x9f\\\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(raw)
    )
      return null
    if (socket && /^wss:\/\//i.test(raw)) raw = "https://" + raw.slice(6)
    if (!/^https:\/\/[^/]/i.test(raw)) return null
    try {
      const u = new URL(raw)
      const host = u.hostname.replace(/\.+$/, "")
      if (!host || u.href.length > 16384 || u.username || u.password || /(^|\.)(onion|i2p)$/.test(host))
        return null
      return u.origin
    } catch {
      return null
    }
  }

  function access(permissions, site) {
    if (!site || !permissions || !Object.hasOwn(permissions, site)) return DENY
    const grant = permissions[site]
    return { scripts: grant?.scripts === true, assets: grant?.assets === true }
  }

  function decide(url, kind, source, permissions) {
    const target = origin(url, kind === "socket")
    if (!target) return { reason: "Non-HTTPS or unsupported address blocked" }
    if (kind === "document") return { third: false, grant: access(permissions, target) }
    if (kind === "frame") return { reason: "Embedded frame blocked" }
    if (kind === "ping") return { reason: "Background report blocked" }
    if (kind === "download") return { reason: "Direct file transfer blocked" }
    const site = origin(source)
    if (!site) return { reason: "Request without a site blocked" }
    const grant = access(permissions, site)
    const third = site !== target
    if (kind === "script" && !grant.scripts) return { reason: "Website script blocked" }
    if (kind === "socket" && (third || !grant.scripts)) return { reason: "Socket request blocked" }
    if (third && !grant.assets) return { reason: "Third-party resource blocked" }
    return { third, grant }
  }

  function csp(grant, address) {
    const sources = grant.assets ? "https:" : "'self'"
    // A resource exception does not grant arbitrary cross-origin sockets.
    const socket = grant.scripts && origin(address)
    const rules = [
      // Keep origin storage, forms and Cairn-reviewed downloads usable.
      // Never allow a page to open another window, even with a user gesture.
      "sandbox allow-same-origin allow-forms allow-downloads" + (grant.scripts ? " allow-scripts" : ""),
      "object-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "form-action https:",
      "connect-src " + sources + (socket ? " " + socket.replace("https:", "wss:") : ""),
      "img-src " + sources + " data: blob:",
      "media-src " + sources + " data: blob:",
      "font-src " + sources + " data:",
      "style-src " + sources + " 'unsafe-inline'",
    ]
    if (!grant.scripts) rules.push("script-src 'none'")
    return rules.join("; ")
  }

  function needsReview(type, disposition) {
    if (disposition.trim() && !/^\s*inline\s*(?:;|$)/i.test(disposition)) return true
    const mime = type.split(";", 1)[0].trim().toLowerCase()
    // Gecko's external helper app must never be the fallback for an unknown
    // document. Keep only known in-browser document types on the rendering path.
    return !/^(text\/(html|plain|xml|css|javascript)|application\/(xhtml\+xml|xml|json|javascript)|image\/(avif|bmp|gif|jpeg|png|svg\+xml|webp|x-icon))$/.test(
      mime,
    )
  }

  function install({ tabs, permissions, request, blocked, download }) {
    const { interfaces: ci, results: cr } = Components
    const cp = ci.nsIContentPolicy
    const registrar = Components.manager.QueryInterface(ci.nsIComponentRegistrar)
    const contract = "@cairn.local/browser-navigation-policy;1"
    const classID = Components.ID("{39a48b02-3d5d-4c5e-9358-278cba368dae}")
    const topics = [
      "http-on-modify-request",
      "http-on-before-connect",
      "http-on-examine-response",
      "http-on-examine-cached-response",
      "http-on-examine-merged-response",
    ]
    const pending = new Map()
    const claimed = new WeakSet()
    let closed = false

    function kindOf(info) {
      // A nested context must not submit a request as the top-level tab,
      // including requests originating in a local about:blank frame.
      if (context(info)?.parent) return "frame"
      switch (info.externalContentPolicyType) {
        case cp.TYPE_DOCUMENT:
          return "document"
        case cp.TYPE_SUBDOCUMENT:
          return "frame"
        case cp.TYPE_SCRIPT:
          return "script"
        case cp.TYPE_WEBSOCKET:
          return "socket"
        case cp.TYPE_PING:
        case cp.TYPE_BEACON:
        case cp.TYPE_CSP_REPORT:
        case cp.TYPE_SPECULATIVE:
          return "ping"
        case cp.TYPE_SAVEAS_DOWNLOAD:
          return "download"
        default:
          return "resource"
      }
    }

    function context(info) {
      return info.targetBrowsingContext ?? info.browsingContext ?? info.associatedBrowsingContext
    }

    function owner(info) {
      const top = context(info)?.top
      if (!top) return null
      for (const tab of tabs()) {
        const browser = tab.browser
        if (
          browser &&
          (browser === top.embedderElement || (top.id && browser.browsingContext?.id === top.id))
        )
          return tab
      }
      return null
    }

    function reject(channel, tab, reason) {
      channel.cancel(cr.NS_ERROR_BLOCKED_BY_POLICY)
      if (tab) blocked(tab, reason)
    }

    // Only a positive reply for this exact tab generation resumes a document.
    // Replacing a view, quitting and losing the Rust pipe all fail closed.
    function approve(channel, tab, source) {
      const { id, revision, browser } = tab
      const current = pending.get(browser)
      if (current?.channel === channel) return
      channel.suspend()
      // Replacing the URL in an existing tab need not change its revision.
      // At most one outstanding decision can authorize this browser.
      current?.finish(false)
      function finish(approved) {
        if (pending.get(browser)?.channel !== channel) return
        pending.delete(browser)
        clearTimeout(timeout)
        try {
          const live = !closed && owner(channel.loadInfo)
          approved &&= live && live.id === id && live.revision === revision && live.browser === browser
        } catch {
          approved = false
        }
        try {
          if (!approved) channel.cancel(cr.NS_BINDING_ABORTED)
        } catch {
          // Do not resume a denied channel if cancellation could not complete.
          return
        }
        try {
          channel.resume()
        } catch {
          // A discarded channel must not prevent teardown of remaining views.
        }
      }
      pending.set(browser, { channel, finish })
      const timeout = setTimeout(() => finish(false), 15000)
      try {
        const details = { method: channel.requestMethod, redirect: !!channel.loadInfo.redirectChain?.length }
        Promise.resolve(request(tab, channel.URI.spec, "mainFrame", source, details)).then(
          (answer) => finish(answer?.allow === true),
          () => finish(false),
        )
      } catch {
        finish(false)
      }
    }

    function header(channel, name) {
      try {
        return channel.getResponseHeader(name)
      } catch {
        return ""
      }
    }

    function examine(channel, topic) {
      const info = channel.loadInfo
      const tab = owner(info)
      if (!tab) {
        // System traffic such as certificate checks is outside page policy.
        // A request left behind by a closed content view has no authority.
        if (context(info)?.isContent || info.loadingPrincipal?.isContentPrincipal)
          channel.cancel(cr.NS_BINDING_ABORTED)
        return
      }
      const kind = kindOf(info)
      const document = kind === "document"
      // nsILoadInfo supplies a loading principal for every non-document
      // request. Never borrow a new page's grants for an unidentified load.
      const source = document ? tab.browser.currentURI?.spec : info.loadingPrincipal?.originNoSuffix
      const decision = decide(channel.URI.spec, kind, source, permissions())
      if (decision.reason) return reject(channel, tab, decision.reason)
      if (topic === "http-on-modify-request") {
        if (document) approve(channel, tab, source)
        else if (decision.third) channel.loadFlags |= ci.nsIRequest.LOAD_ANONYMOUS
        return
      }
      if (topic === "http-on-before-connect") {
        if (decision.third) {
          channel.setRequestHeader("Cookie", "", false)
          channel.setRequestHeader("Authorization", "", false)
        }
        return
      }
      if (decision.third && header(channel, "Set-Cookie")) channel.setResponseHeader("Set-Cookie", "", false)
      const status = channel.responseStatus
      // A bare 304 has no body or MIME type. Gecko separately delivers the
      // combined representation via http-on-examine-merged-response.
      if (status === 304 && topic === "http-on-examine-response") return
      // Only these five codes with a Location are HTTP redirects in Gecko.
      // 300 and a 302 with no destination can both carry normal documents.
      const location = [301, 302, 303, 307, 308].includes(status) && header(channel, "Location").trim()
      if (location) {
        let target
        try {
          target = origin(new URL(location, channel.URI.spec).href)
        } catch {
          // A malformed redirect has no approved destination.
        }
        if (!target) return reject(channel, tab, "Unsupported redirect blocked")
      }
      if (!document || claimed.has(channel)) return
      if (location) {
        // Firefox can render a 3xx body when following a redirect fails. A
        // redirect body must not run script, even when its target has a grant.
        channel.setResponseHeader("Content-Security-Policy", csp(DENY), true)
        return
      }
      const forceDownload = tab.forceDownload === true
      tab.forceDownload = false
      if (status === 204 || status === 205) return
      // A download attribute may request an attachment without a header.
      let attachment = false
      try {
        attachment = channel.contentDisposition === ci.nsIChannel.DISPOSITION_ATTACHMENT
      } catch {
        // No Content-Disposition on the channel. Still check MIME below.
      }
      if (
        forceDownload ||
        attachment ||
        needsReview(header(channel, "Content-Type"), header(channel, "Content-Disposition"))
      ) {
        if (download?.(tab, channel) === true) claimed.add(channel)
        else reject(channel, tab, "File transfer could not be reviewed")
        return
      }
      // Append a separate policy. Never replace the site's own restrictions.
      channel.setResponseHeader("Content-Security-Policy", csp(decision.grant, channel.URI.spec), true)
      tab.browser.browsingContext.allowJavascript = decision.grant.scripts === true
    }

    const policy = {
      QueryInterface: ChromeUtils.generateQI(["nsIContentPolicy", "nsIObserver", "nsIFactory"]),
      createInstance(iid) {
        return this.QueryInterface(iid)
      },
      shouldLoad(uri, info) {
        try {
          const kind = kindOf(info)
          if (!["document", "frame", "download"].includes(kind)) return cp.ACCEPT
          const siteInitiated = info.triggeringPrincipal?.isContentPrincipal === true
          if (!owner(info)) return siteInitiated ? cp.REJECT_POLICY : cp.ACCEPT
          if (kind !== "document") return cp.REJECT_POLICY
          if (!origin(uri.spec) && (uri.spec !== "about:blank" || siteInitiated)) return cp.REJECT_POLICY
          return cp.ACCEPT
        } catch {
          return cp.REJECT_POLICY
        }
      },
      shouldProcess() {
        return cp.ACCEPT
      },
      observe(subject, topic) {
        const channel = subject.QueryInterface(ci.nsIHttpChannel)
        try {
          examine(channel, topic)
        } catch {
          channel.cancel(cr.NS_ERROR_BLOCKED_BY_POLICY)
        }
      },
    }
    const registered = []
    function dispose() {
      if (closed) return
      closed = true
      for (const { finish } of pending.values()) finish(false)
      for (const topic of registered) Services.obs.removeObserver(policy, topic)
      Services.catMan.deleteCategoryEntry("content-policy", contract, false)
      registrar.unregisterFactory(classID, policy)
    }
    dispose.cancel = (tab) => pending.get(tab.browser)?.finish(false)
    registrar.registerFactory(classID, "Cairn document policy", contract, policy)
    try {
      Services.catMan.addCategoryEntry("content-policy", contract, contract, false, true)
      for (const topic of topics) {
        Services.obs.addObserver(policy, topic)
        registered.push(topic)
      }
    } catch (error) {
      dispose()
      throw error
    }
    return dispose
  }

  return Object.freeze({ install, origin, decide, csp, needsReview })
})()

if (typeof module === "object" && module.exports) module.exports = CairnPolicy
