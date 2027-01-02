// Test-only chrome helper for a disposable Cairn -app window. Exercising the
// real XPCOM contract requires Gecko. No dialog opens or file is selected.
function checkGeckoUploads(window) {
  const contract = "@mozilla.org/filepicker;1"
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar)
  const original = registrar.contractIDToCID(contract)
  const FP = Ci.nsIFilePicker
  const unexpected = () => {
    throw Error("Unexpected file request")
  }
  const uploads = CairnUploads.install({
    window,
    tabForContext: unexpected,
    send: unexpected,
    notice: unexpected,
  })
  try {
    if (registrar.contractIDToCID(contract).equals(original)) throw Error("Picker contract did not change")
    for (const mode of [FP.modeOpen, FP.modeSave]) {
      const picker = Cc[contract].createInstance(FP)
      picker.init(window.browsingContext, "Cairn layout", mode)
      picker.appendFilter("Layout", "*.json")
      picker.defaultString = "Cairn layout.json"
      picker.addToRecentDocs = true
      if (picker.mode !== mode || picker.addToRecentDocs) throw Error("Native picker delegation failed")
    }
    uploads.reset()
  } finally {
    uploads.close()
  }
  if (!registrar.contractIDToCID(contract).equals(original) || !Cc[contract].createInstance(FP))
    throw Error("Native file picker was not restored")
  return { delegated: true, restored: true }
}
