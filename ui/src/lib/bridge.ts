import type { Action, BrowserState } from "./state"

export type ResponseKind = "notice" | "result" | "submitted" | "focus"
declare global {
  interface Window {
    webkit: { messageHandlers: { cairn: { postMessage: (data: string) => void } } }
    render: (s: BrowserState) => void
    receive: (kind: ResponseKind, value: string) => void
    preview: (seq: number, message: string) => void
  }
}

export function send(action: Action, value: string | number = "") {
  window.webkit.messageHandlers.cairn.postMessage(JSON.stringify([action, String(value)]))
}
export const dismiss = () => send("dismiss")
let serial = 0
let current: ((message: string) => void) | undefined
export function predict(input: string, receive: (message: string) => void) {
  current = receive
  window.webkit.messageHandlers.cairn.postMessage(JSON.stringify(["preview", input, ++serial]))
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
