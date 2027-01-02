export class CairnPageParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const context = this.browsingContext
    if (context.parent || context.currentWindowGlobal !== this.manager) return
    const browser = context.embedderElement
    const host = browser?.ownerGlobal?.Cairn
    const tab = host?.tabForContext(context)
    if (!tab || tab.browser !== browser) return
    if (name === "focus") {
      host.pageEvent(tab, "focus")
      return
    }
    if (name === "link" && typeof data?.url === "string" && data.url.length <= 16384)
      host.link(tab, data.url, data.newTab === true, data.download === true)
  }
}
