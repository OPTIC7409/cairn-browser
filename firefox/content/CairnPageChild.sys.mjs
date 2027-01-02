// This actor runs in Gecko's isolated content process, never in a website's
// JS global. It can request review of a link, never invoke a browser command.
export class CairnPageChild extends JSWindowActorChild {
  handleEvent(event) {
    if (!event.isTrusted) return
    const stop = () => {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    if (event.type === "paste" || event.type === "drop" || event.type === "dragover") {
      const transfer = event.clipboardData || event.dataTransfer
      if (transfer?.types.includes("Files") || transfer?.files.length) stop()
      return
    }
    if (event.type === "pointerdown") {
      this.sendAsyncMessage("focus")
      return
    }
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return
    const anchor = event
      .composedPath()
      .find((el) => (el?.localName === "a" || el?.localName === "area") && el.hasAttribute("href"))
    if (!anchor) return
    let target
    try {
      target = new URL(anchor.getAttribute("href"), anchor.baseURI)
    } catch {
      stop()
      return
    }
    const newTab =
      event.button === 1 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (!!anchor.target && !["_self", "_top", "_parent"].includes(anchor.target))
    const download = anchor.hasAttribute("download")
    if (
      !newTab &&
      !download &&
      target.origin === this.document.location.origin &&
      target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      !target.search
    )
      return
    stop()
    if (target.href.length <= 16384) this.sendAsyncMessage("link", { url: target.href, newTab, download })
  }
}
