import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { App } from "./app/app"
import { connectDesktop, acceptPreview, focusField, forgetPreview, send } from "./lib/bridge"
import type { BrowserState } from "./lib/state"

const root = createRoot(document.getElementById("root")!)
let state: BrowserState | undefined
let result = "",
  notice = "",
  timer = 0

function render() {
  const s = state
  if (s)
    flushSync(() =>
      root.render(
        <App
          s={s}
          result={result}
          notice={notice}
          again={() => {
            result = ""
            render()
            send("check")
          }}
        />,
      ),
    )
}

window.render = (s) => {
  const different = s.id !== state?.id
  const focus =
    s.rules === "ready" &&
    s.home &&
    !s.panel &&
    !s.editing &&
    !s.finding &&
    (different || state?.rules !== "ready" || (state?.panel && !s.panel))
  if (different) {
    forgetPreview()
    notice = ""
  }
  if (s.panel !== state?.panel) result = ""
  state = s
  render()
  if (focus) focusField("search")
}
window.preview = acceptPreview
window.receive = (kind, value) => {
  switch (kind) {
    case "focus":
      focusField(value)
      return
    case "result":
      result = value
      break
    case "notice":
      notice = value
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        notice = ""
        render()
      }, 4200)
      break
    case "submitted":
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      forgetPreview()
      notice = ""
      break
  }
  render()
}
connectDesktop()
if (window.cairnDesktop) {
  document.documentElement.dataset.desktop = "true"
  window.cairnDesktop.onMessage((message) => {
    if (message[0] === "state") window.render(message[1])
    else if (message[0] === "preview") window.preview(message[1], message[2])
    else window.receive(message[0], message[1])
  })
}
for (const event of ["dragover", "drop", "contextmenu"])
  document.addEventListener(event, (e) => e.preventDefault())
