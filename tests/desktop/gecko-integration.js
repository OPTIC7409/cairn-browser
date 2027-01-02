// Loaded only in the disposable copy assembled by --smoke. Never bundled.
;(() => {
  "use strict"
  const launch = Cairn.start
  const result = Services.env.get("CAIRN_TEST_RESULT")
  const checks = {}
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const check = (ok, reason) => {
    if (!ok) throw Error(reason)
  }
  Cairn.start = async () => {
    let report
    try {
      Services.io.manageOfflineStatus = false
      Services.io.offline = true
      checks.uploads = checkGeckoUploads(window)
      const probe = CairnPages.element(88)
      try {
        checks.policy = await checkGeckoPolicy(probe)
      } finally {
        probe.remove()
      }
      await launch()
      check(await Cairn.ready, "Cairn failed to initialize")
      const shell = document.querySelector("#shell")
      const doc = shell.contentDocument
      for (let i = 0; i < 100 && !doc.getElementById("address"); i++) await pause(30)
      check(
        doc.nodePrincipal.isNullPrincipal && doc.getElementById("address") && doc.getElementById("search"),
        "The sandboxed interface did not render",
      )
      const ui = (name, value = "") => Cairn.send(["ui", [name, value]])
      await ui("isolated")
      check(Cairn.state.tabs.length === 2 && Cairn.state.isolated, "Isolated tab did not open")
      await ui("split")
      check(Cairn.state.pair?.length === 2 && Cairn.state.geometry.second > 0, "Split failed")
      await ui("check")
      for (let i = 0; i < 60 && !doc.body.textContent.includes("All five checks passed"); i++) await pause(25)
      check(doc.body.textContent.includes("All five checks passed"), "In-app isolation check failed")
      await ui("reset")
      checks.shell = { sandbox: true, split: true, reset: true, isolation: true }
      checks.browsing = await checkGeckoBrowsing(Cairn)
      checks.downloads = await checkGeckoDownloads(Cairn)
      report = { ok: true, checks }
    } catch (error) {
      const reason = String(error).replaceAll(/(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^ ]+/gi, "[path]")
      report = {
        ok: false,
        checks,
        reason: reason.slice(0, 430),
        location: error.fileName?.split("/").pop(),
        line: error.lineNumber,
      }
    } finally {
      try {
        await IOUtils.writeUTF8(result, JSON.stringify(report))
      } finally {
        Services.startup.quit(Ci.nsIAppStartup.eForceQuit)
      }
    }
  }
})()
