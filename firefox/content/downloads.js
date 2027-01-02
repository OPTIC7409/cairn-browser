// Own the helper-app handoff in this private XUL application. Gecko pumps
// the original response into a private Rust reservation, never a second GET.
var CairnDownloads = (() => {
  "use strict"

  function install(host) {
    if (
      Services.appinfo.ID !== "{1e348620-1c1a-45be-a0ac-b832377ae4bf}" ||
      Services.appinfo.processType !== Ci.nsIXULRuntime.PROCESS_TYPE_DEFAULT
    )
      throw Error("Download review requires Cairn's parent process")
    const contract = "@mozilla.org/uriloader/external-helper-app-service;1"
    const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar)
    const original = registrar.contractIDToCID(contract)
    const native = Cc[contract].getService(Ci.nsIExternalHelperAppService)
    const replacement = Services.uuid.generateUUID()
    const listenQI = ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"])
    let reservation = null
    let reserving = null
    let active = null
    let closed = false

    function sync(state) {
      if (
        closed ||
        state.files.current ||
        active ||
        reserving === state.session ||
        reservation?.session === state.session
      )
        return
      const session = state.session
      reserving = session
      reservation = null
      host
        .send(["reserve", session])
        .then((answer) => {
          if (closed || session !== host.state.session || reserving !== session) return
          reserving = null
          if (!Array.isArray(answer) || !Number.isSafeInteger(answer[0]) || !PathUtils.isAbsolute(answer[1]))
            return host.notice("Private download space is unavailable.")
          reservation = { session, id: answer[0], path: answer[1] }
        })
        .catch(() => {
          if (reserving === session) reserving = null
        })
    }
    function cancel(channel) {
      try {
        channel.cancel(Cr.NS_BINDING_ABORTED)
      } catch {}
    }
    function end(job, success) {
      if (active !== job) return
      active = null
      clearTimeout(job.timer)
      if (job.saver) job.saver.observer = null
      job.accepted
        .then((id) => {
          if (closed || job.session !== host.state.session) return
          if (id === job.id) return host.send(["complete", job.id, success])
          sync(host.state)
        })
        .catch(() => {})
    }
    function abort(job) {
      if (active !== job) return
      cancel(job.channel)
      try {
        job.saver?.finish(Cr.NS_ERROR_FAILURE)
      } catch {}
      end(job, false)
    }
    function suggested(channel) {
      try {
        if (channel.contentDispositionFilename) return channel.contentDispositionFilename.slice(-1024)
      } catch {}
      try {
        return (
          decodeURIComponent(channel.URI.QueryInterface(Ci.nsIURL).fileName).slice(-1024) || "download.bin"
        )
      } catch {
        return "download.bin"
      }
    }

    function download(tab, channel) {
      if (
        closed ||
        host.tabs.get(tab.id) !== tab ||
        active ||
        host.state.files.current ||
        !reservation ||
        reservation.session !== host.state.session ||
        !CairnPolicy.origin(channel.URI.spec) ||
        channel.responseStatus !== 200
      ) {
        host.notice("Download blocked. A complete response and a free review slot are required.")
        host.pageEvent(tab, "downloaded")
        return false
      }
      const name = suggested(channel)
      channel.contentDisposition = Ci.nsIChannel.DISPOSITION_ATTACHMENT
      if (channel.contentDisposition !== Ci.nsIChannel.DISPOSITION_ATTACHMENT) return false
      let expected = -1
      try {
        if (!channel.getResponseHeader("Content-Encoding")) expected = channel.contentLength
      } catch {
        expected = channel.contentLength
      }
      const job = { ...reservation, channel, saver: null, started: false, received: 0, expected }
      reservation = null
      active = job
      tab.downloading = true
      job.timer = setTimeout(() => abort(job), 15000)
      job.accepted = host.send(["download", tab.id, tab.revision, channel.URI.spec, name, job.id])
      job.accepted.then(
        (id) => {
          if (id !== job.id) abort(job)
        },
        () => abort(job),
      )
      host.pageEvent(tab, "downloaded")
      return true
    }

    function listener(_mime, channel) {
      const job = active
      if (!job || job.channel !== channel || job.started || closed) {
        cancel(channel)
        // Never invoke Firefox's regular saver or an external application.
        return {
          QueryInterface: listenQI,
          onStartRequest: cancel,
          onDataAvailable: cancel,
          onStopRequest() {},
        }
      }
      job.started = true
      clearTimeout(job.timer)
      return {
        QueryInterface: listenQI,
        onStartRequest(request) {
          if (active !== job || request !== channel || job.saver) {
            cancel(request)
            return abort(job)
          }
          try {
            const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile)
            file.initWithPath(job.path)
            if (file.exists()) throw Error("Already occupied")
            const saver = (job.saver = Cc[
              "@mozilla.org/network/background-file-saver;1?mode=streamlistener"
            ].createInstance(Ci.nsIBackgroundFileSaver))
            job.sink = saver.QueryInterface(Ci.nsIStreamListener)
            saver.observer = {
              onTargetChange() {},
              onSaveComplete(_s, status) {
                end(job, job.stopped === true && Components.isSuccessCode(status))
              },
            }
            job.sink.onStartRequest(request)
            saver.setTarget(file, false)
          } catch {
            abort(job)
          }
        },
        onDataAvailable(request, stream, offset, count) {
          if (active !== job || !job.sink || job.stopped) return cancel(request)
          try {
            job.sink.onDataAvailable(request, stream, offset, count)
            job.received += count
          } catch {
            abort(job)
          }
        },
        onStopRequest(request, status) {
          if (active !== job || job.stopped) return
          try {
            if (job.expected >= 0 && job.received !== job.expected) status = Cr.NS_ERROR_FAILURE
            job.stopped = Components.isSuccessCode(status)
            job.sink.onStopRequest(request, status)
            if (job.stopped) job.saver.finish(Cr.NS_OK)
          } catch {
            abort(job)
          }
        },
      }
    }
    const service = {
      QueryInterface: ChromeUtils.generateQI(["nsIExternalHelperAppService"]),
      createListener: listener,
      doContent: listener,
      applyDecodingForExtension(ext, encoding) {
        return native.applyDecodingForExtension(ext, encoding)
      },
      getPreferredDownloadsDirectory() {
        throw Cr.NS_ERROR_NOT_AVAILABLE
      },
    }
    const factory = {
      QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
      createInstance(iid) {
        return service.QueryInterface(iid)
      },
    }
    function reset() {
      if (active) abort(active)
      if (reservation?.session !== host.state?.session) reservation = null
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
    registrar.registerFactory(replacement, "Cairn download review", contract, factory)
    try {
      if (
        !registrar.contractIDToCID(contract).equals(replacement) ||
        Cc[contract].getService(Ci.nsIExternalHelperAppService) === native
      )
        throw Error("Could not secure the Firefox download service")
    } catch (error) {
      close()
      throw error
    }
    return Object.freeze({
      download,
      sync,
      reset,
      close,
      cancel(id) {
        if (active?.id === id) abort(active)
      },
    })
  }
  return Object.freeze({ install })
})()
