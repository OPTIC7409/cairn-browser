// Gecko views are siblings of the trusted shell, never children of a web page.
var CairnPages = (() => {
  "use strict"
  const { STATE_STOP, STATE_IS_WINDOW, LOCATION_CHANGE_ERROR_PAGE } = Ci.nsIWebProgressListener
  const script = "chrome://cairn/content/"
  function installActor() {
    ChromeUtils.registerWindowActor("CairnPage", {
      matches: ["https://*/*"],
      allFrames: false,
      parent: { esModuleURI: script + "CairnPageParent.sys.mjs" },
      child: {
        esModuleURI: script + "CairnPageChild.sys.mjs",
        events: {
          click: { capture: true },
          auxclick: { capture: true },
          pointerdown: { capture: true },
          dragover: { capture: true },
          drop: { capture: true },
          paste: { capture: true },
        },
      },
    })
  }

  function element(context) {
    const browser = document.createXULElement("browser")
    for (const [key, value] of Object.entries({
      type: "content",
      remote: "true",
      maychangeremoteness: "true",
      disableglobalhistory: "true",
      usercontextid: String(context),
      messagemanagergroup: "cairn",
      autocompleteenabled: "false",
    }))
      browser.setAttribute(key, value)
    browser.style.cssText = "visibility:hidden;width:1px;height:1px"
    document.getElementById("workspace").appendChild(browser)
    const bc = browser.browsingContext
    if (
      !browser.isRemoteBrowser ||
      !bc?.useRemoteSubframes ||
      bc.originAttributes.userContextId !== context ||
      bc.originAttributes.privateBrowsingId !== 1
    ) {
      browser.remove()
      throw Error("Firefox could not isolate this tab.")
    }
    bc.allowJavascript = false
    return browser
  }

  function watch(host, tab) {
    const b = tab.browser
    const live = () => host.tabs.get(tab.id) === tab && b.isConnected
    const notify = () => {
      if (!live() || tab.blocked || tab.downloading) return
      const url = b.currentURI?.spec
      if (!CairnPolicy.origin(url)) return
      const loading = b.webProgress.isLoadingDocument
      host.pageEvent(tab, "page", {
        url,
        loading,
        title: b.contentTitle?.slice(0, 512) || "",
        back: b.canGoBack,
        forward: b.canGoForward,
      })
    }
    tab.listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange(progress, request, location, flags) {
        if (!progress.isTopLevel || !live() || tab.downloading) return
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
          tab.history = false
          tab.expected = null
          tab.forceDownload = false
        }
        if (flags & LOCATION_CHANGE_ERROR_PAGE) {
          tab.forceDownload = false
          tab.blocked = true
          host.pageEvent(tab, "error")
        } else if (CairnPolicy.origin(location?.spec)) {
          tab.blocked = false
          notify()
        }
      },
      onStateChange(progress, request, flags, status) {
        if (!progress.isTopLevel || !live() || !(flags & STATE_STOP) || !(flags & STATE_IS_WINDOW)) return
        tab.history = false
        if (tab.downloading) {
          tab.downloading = false
          return
        }
        if (
          !Components.isSuccessCode(status) &&
          status !== Cr.NS_BINDING_ABORTED &&
          status !== Cr.NS_BINDING_REDIRECTED
        ) {
          tab.forceDownload = false
          tab.blocked = true
          host.pageEvent(tab, "error")
        } else {
          window.setTimeout(notify, 0)
        }
      },
      onSecurityChange() {},
      onStatusChange() {},
      onProgressChange() {},
      onContentBlockingEvent() {},
    }
    b.addProgressListener(
      tab.listener,
      Ci.nsIWebProgress.NOTIFY_LOCATION | Ci.nsIWebProgress.NOTIFY_STATE_WINDOW,
    )
    b.addEventListener("DOMTitleChanged", notify)
    b.addEventListener("focus", () => {
      if (live() && tab.visible) host.pageEvent(tab, "focus")
    })
    b.addEventListener("oop-browser-crashed", () => {
      if (live()) host.pageEvent(tab, "error")
    })
    b.addEventListener("DOMWindowClose", (event) => event.preventDefault())
    // Remote content must never obtain window-management privileges.
    b.addEventListener("DOMWillOpenModalDialog", (event) => event.preventDefault())
  }

  function open(host, id, revision, url, zoom, forceDownload = false) {
    if (!CairnPolicy.origin(url)) throw Error("Invalid page address")
    const label = host.state.tabs.find((t) => t.id === id && t.revision === revision)
    if (!label) return
    let tab = host.tabs.get(id)
    const fresh = !tab
    if (fresh) {
      const context = 1024 + (label.isolated ? id : host.state.session)
      const browser = element(context)
      tab = { id, revision, browser, context, visible: false, blocked: false }
      host.tabs.set(id, tab)
      watch(host, tab)
    }
    tab.blocked = false
    tab.downloading = false
    tab.expected = url
    tab.forceDownload = forceDownload === true
    tab.history = false
    tab.lastBlocked = null
    tab.browser.browsingContext.allowJavascript =
      fresh && host.state.permissions[CairnPolicy.origin(url)]?.scripts === true
    tab.browser.fullZoom = zoom / 100
    const triggeringPrincipal = Services.scriptSecurityManager.createNullPrincipal({})
    tab.browser.loadURI(Services.io.newURI(url), { triggeringPrincipal })
  }

  function close(host, tab) {
    host.cancel(tab)
    host.tabs.delete(tab.id)
    try {
      tab.browser.removeProgressListener(tab.listener)
    } catch {}
    try {
      tab.browser.stop()
    } catch {}
    tab.browser.remove()
  }
  function arrange(host) {
    const s = host.state
    const g = s.geometry
    const pair = s.pair ?? [s.id]
    const labels = new Map(s.tabs.map((t) => [t.id, t]))
    for (const tab of host.tabs.values()) {
      const label = labels.get(tab.id)
      if (!label || label.revision !== tab.revision) {
        close(host, tab)
        continue
      }
      const side = pair.indexOf(tab.id)
      const visible =
        side >= 0 && label.ready && !label.error && !s.dragging && !["review", "confirm"].includes(s.panel)
      const b = tab.browser
      if (visible) {
        const x = g.left + (side === 1 ? g.first + g.divider : 0)
        b.style.left = x + "px"
        b.style.top = g.top + g.pane_bar + "px"
        b.style.width = (side === 1 ? g.second : g.first) + "px"
        b.style.height = g.height + "px"
      }
      b.style.visibility = visible ? "visible" : "hidden"
      if (visible !== tab.visible) {
        tab.visible = visible
        b.docShellIsActive = visible
      }
    }
  }
  function action(host, id, command, value) {
    const tab = host.tabs.get(id)
    if (!tab) return
    const b = tab.browser
    switch (command) {
      case "focus":
        if (tab.visible) b.focus()
        break
      case "back":
        if (b.canGoBack) {
          tab.history = true
          b.goBack()
        }
        break
      case "forward":
        if (b.canGoForward) {
          tab.history = true
          b.goForward()
        }
        break
      case "reload":
        b.reload()
        break
      case "stop":
        tab.forceDownload = false
        tab.expected = null
        tab.history = false
        host.cancel(tab)
        b.stop()
        if (!tab.visible) host.pageEvent(tab, "error", "stopped")
        else host.pageEvent(tab, "downloaded")
        break
      case "zoom":
        b.fullZoom = value / 100
        break
      case "end-find":
        tab.lastFind = ""
        b.finder.removeSelection()
        break
      case "match":
      case "reverse":
        if (!tab.findListener) {
          tab.findListener = {
            onFindResult: (r) => {
              if (
                host.state.id === id &&
                host.state.finding &&
                r.result === Ci.nsITypeAheadFind.FIND_NOTFOUND
              )
                host.notice("No matches on this page.")
            },
          }
          b.finder.addResultListener(tab.findListener)
        }
        if (tab.lastFind === value || command === "reverse")
          b.finder.findAgain(value, command === "reverse", false, false)
        else b.finder.fastFind(value, false, false)
        tab.lastFind = value
        break
    }
  }
  return Object.freeze({ installActor, element, open, close, arrange, action })
})()
