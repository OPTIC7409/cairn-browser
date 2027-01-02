// Keep paths, file handles and keys in the trusted host and Rust controller.
var CairnFiles = (() => {
  "use strict"

  function dialog(title, save, filename) {
    const FP = Ci.nsIFilePicker
    const picker = Cc["@mozilla.org/filepicker;1"].createInstance(FP)
    picker.init(window.browsingContext, title, save ? FP.modeSave : FP.modeOpen)
    picker.addToRecentDocs = false
    if (save) picker.defaultString = filename
    return new Promise((resolve) =>
      picker.open((result) => {
        // Match Rust's create_new contract, regardless of picker UI.
        resolve(result === FP.returnOK ? picker.file?.path : null)
      }),
    )
  }

  function install(host) {
    const { tabForContext, notice } = host
    const send = (message) => host.send(message)
    const uploads = CairnUploads.install({ window, tabForContext, send, notice })
    let downloads
    try {
      downloads = CairnDownloads.install(host)
    } catch (error) {
      uploads.close()
      throw error
    }
    async function choose([name, id, filename]) {
      if (name === "key") {
        const input = { value: "" }
        if (
          Services.prompt.promptPassword(
            window,
            "VirusTotal",
            "API key for this session. Only file fingerprints are sent.",
            input,
            null,
            { value: false },
          )
        ) {
          const answer = send(["key", id, input.value.trim()])
          input.value = ""
          await answer
        }
        return
      }
      const saving = name !== "load-layout"
      const path = await dialog(
        name === "save" ? "Save reviewed file" : saving ? "Save layout" : "Open layout",
        saving,
        filename ?? "Cairn layout.json",
      )
      if (path) await send([name === "save" ? "save-to" : name, id, path])
    }
    function handle(effect) {
      switch (effect[0]) {
        case "key":
        case "save":
        case "save-layout":
        case "load-layout":
          choose(effect).catch(() => notice("The file or key dialog could not be opened."))
          break
        case "cancel-download":
          downloads.cancel(effect[1])
          break
        case "share":
        case "cancel-upload":
          uploads.handle(effect)
          break
      }
    }
    return {
      download: downloads.download,
      sync: downloads.sync,
      handle,
      reset() {
        uploads.reset()
        downloads.reset()
      },
      close() {
        try {
          downloads.close()
        } finally {
          uploads.close()
        }
      },
    }
  }
  return Object.freeze({ install })
})()
