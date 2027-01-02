import type { Action, BrowserState } from "./state"

export type ResponseKind = "notice" | "result" | "submitted" | "focus"
declare global {
  interface Window {
    cairnDesktop?: {
      postMessage: (body: string) => void
      onMessage: (listener: (message: DesktopMessage) => void) => void
    }
    webkit: { messageHandlers: { cairn: { postMessage: (data: string) => void } } }
    render: (s: BrowserState) => void
    receive: (kind: ResponseKind, value: string) => void
    preview: (seq: number, message: string) => void
  }
}

type DesktopMessage = ["state", BrowserState] | ["preview", number, string] | [ResponseKind, string]

// The Firefox host loads this document in its own sandboxed frame. Only the
// direct parent can send state. Website views live in separate processes.
export function connectDesktop() {
  if (window.location.href !== "chrome://cairn/content/shell.html" || window.parent === window) return
  let port: MessagePort | undefined
  window.cairnDesktop = {
    postMessage(body) {
      port?.postMessage(body)
    },
    onMessage(listener) {
      window.addEventListener("message", (event) => {
        if (port || !event.isTrusted || event.data !== "cairn-shell" || event.ports.length !== 1) return
        if (event.source && event.source !== window.parent) return
        port = event.ports[0]
        port.onmessage = (reply) => {
          if (typeof reply.data === "string") listener(JSON.parse(reply.data) as DesktopMessage)
        }
        port.postMessage("ready")
      })
    },
  }
}

export function shortcut(label: string) {
  if (typeof window === "undefined" || !window.cairnDesktop || window.navigator?.platform?.startsWith("Mac"))
    return label
  return label.replaceAll("⇧⌘", "Ctrl+Shift+").replaceAll("⌘", "Ctrl+")
}

function post(message: unknown[]) {
  const target = window.cairnDesktop ?? window.webkit.messageHandlers.cairn
  target.postMessage(JSON.stringify(message))
}

export function send(action: Action, value: string | number = "") {
  post([action, String(value)])
}
export const dismiss = () => send("dismiss")
let serial = 0
let current: ((message: string) => void) | undefined
export function predict(input: string, receive: (message: string) => void) {
  current = receive
  post(["preview", input, ++serial])
}
export function forgetPreview() {
  current = undefined
  serial++
}
export function acceptPreview(n: number, message: string) {
  if (n === serial) current?.(message)
}
export function focusField(id: string) {
  const field = document.getElementById(id === "location" ? "address" : id)
  if (field instanceof HTMLInputElement) {
    field.focus({ preventScroll: true })
    field.select()
  }
}
