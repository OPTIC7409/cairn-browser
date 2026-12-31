import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { send } from "@/lib/bridge"
import { movePanel, resized, type Handle } from "@/lib/layout"
import type { BrowserState, Layout, Part, Side } from "@/lib/state"

type Start = { el: HTMLElement; x: number; y: number; active: boolean; pointer: number } & (
  | { type: "resize"; which: Handle }
  | { type: "panel"; part: Part }
  | { type: "tab"; id: number }
)
export type Drop = { kind: "split" | "panel"; zone: Side | "off"; part?: Part }
export const applyLayout = (l: Layout) => send("layout", JSON.stringify(l))

function hitTest(e: PointerEvent, s: BrowserState) {
  const target = document.elementFromPoint(e.clientX, e.clientY)
  const tab = target?.closest<HTMLElement>("[data-drag-tab]")
  const panel = target?.closest<HTMLElement>("[data-widget]")
  const dock = target?.closest<HTMLElement>("[data-dock]")?.dataset.dock as Side | undefined
  const strip = target?.closest("[data-slot=tab-strip]")
  const body = e.clientY > s.geometry.top
  const width = innerWidth - s.geometry.inspector
  const zone: Side | "off" =
    dock ?? (!body ? "off" : e.clientX < width * 0.3 ? "left" : e.clientX > width * 0.7 ? "right" : "off")
  const side: Side = e.clientX < width / 2 ? "left" : "right"
  const bounds = panel?.getBoundingClientRect()
  const after = !!bounds && e.clientY > bounds.top + bounds.height / 2
  const next = after ? (panel?.nextElementSibling as HTMLElement | null) : panel
  const before = next?.dataset.widget as Part | undefined
  return { tab, panel, dock, strip, body, zone, side, before, after }
}

export function useDrag(state: BrowserState) {
  const latest = useRef(state)
  useLayoutEffect(() => {
    latest.current = state
  })
  const [drop, setDrop] = useState<Drop | null>(null)
  useEffect(() => {
    let drag: Start | null = null,
      blockClick = false,
      blockTimer = 0,
      animation = 0
    let pending: Layout | null = null
    function clearMark() {
      document
        .querySelectorAll(".drop-before,.drop-after")
        .forEach((el) => el.classList.remove("drop-before", "drop-after"))
    }
    function flush() {
      if (pending) applyLayout(pending)
      pending = null
      animation = 0
    }
    function start(e: PointerEvent) {
      blockClick = false
      if (
        drag ||
        e.button !== 0 ||
        !e.isPrimary ||
        latest.current.panel ||
        !(e.target instanceof Element) ||
        e.target.closest("[data-no-drag]")
      )
        return
      const el = e.target.closest<HTMLElement>("[data-resize],[data-part],[data-drag-tab]")
      if (!el) return
      const pos = { x: e.clientX, y: e.clientY, el, active: false, pointer: e.pointerId }
      if (el.dataset.resize) drag = { ...pos, type: "resize", which: el.dataset.resize as Handle }
      else if (el.dataset.part) drag = { ...pos, type: "panel", part: el.dataset.part as Part }
      else drag = { ...pos, type: "tab", id: Number(el.dataset.dragTab) }
    }
    function update(e: PointerEvent) {
      const d = drag
      if (!d || e.pointerId !== d.pointer) return
      if (!d.active) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return
        d.active = true
        try {
          document.body.setPointerCapture(e.pointerId)
        } catch {
          /* The pointer may have left the window. */
        }
        document.body.classList.add(d.type === "resize" ? "sizing" : "grabbing")
        if (d.type !== "resize") send("drag", "start")
      }
      e.preventDefault()
      const s = latest.current,
        g = s.geometry
      if (d.type === "resize") {
        const width =
          d.which === "split"
            ? (100 * (e.clientX - g.left - g.divider / 2)) / (g.first + g.second)
            : d.which === "left"
              ? e.clientX
              : innerWidth - e.clientX
        pending = resized(s.layout, d.which, width)
        if (!animation) animation = requestAnimationFrame(flush)
        return
      }
      const { tab, panel, body, dock, zone, strip, side, after } = hitTest(e, s)
      clearMark()
      const dest = d.type === "tab" ? tab : panel
      if (dest && dest !== d.el) {
        const trailing =
          d.type === "tab"
            ? Boolean(d.el.compareDocumentPosition(dest) & Node.DOCUMENT_POSITION_FOLLOWING)
            : after
        dest.classList.add(trailing ? "drop-after" : "drop-before")
      }
      if (dock || strip || !body) setDrop(null)
      else if (d.type === "tab") setDrop({ kind: "split", zone: side })
      else setDrop({ kind: "panel", part: d.part, zone })
    }
    function end(e?: PointerEvent) {
      const d = drag
      if (!d || (e && e.pointerId !== d.pointer)) return
      drag = null
      if (!d.active) return
      blockClick = true
      clearTimeout(blockTimer)
      blockTimer = window.setTimeout(() => {
        blockClick = false
      }, 160)
      document.body.classList.remove("grabbing", "sizing")
      clearMark()
      setDrop(null)
      if (d.type === "resize") {
        cancelAnimationFrame(animation)
        flush()
        return
      }
      send("drag", "end")
      if (!e || latest.current.panel) return
      const s = latest.current
      const { tab, panel, dock, strip, body, zone, side, before } = hitTest(e, s)
      if (d.type === "tab") {
        if (tab) send("reorder", JSON.stringify([d.id, Number(tab.dataset.dragTab)]))
        else if (dock) applyLayout(movePanel(s.layout, "tabs", dock, before))
        else if (strip) applyLayout(movePanel(s.layout, "tabs", "off"))
        else if (body) send("split-at", JSON.stringify([d.id, side === "left" ? 0 : 1]))
      } else if (panel?.dataset.widget !== d.part) {
        applyLayout(movePanel(s.layout, d.part, strip ? "off" : zone, before))
      }
    }
    const cancel = () => end()
    const suppress = (e: MouseEvent) => {
      if (blockClick) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag?.active) {
        e.stopImmediatePropagation()
        cancel()
      }
    }
    document.addEventListener("pointerdown", start, true)
    document.addEventListener("pointermove", update, true)
    document.addEventListener("pointerup", end, true)
    document.addEventListener("pointercancel", cancel, true)
    document.addEventListener("click", suppress, true)
    document.addEventListener("keydown", escape, true)
    window.addEventListener("blur", cancel)
    return () => {
      clearTimeout(blockTimer)
      cancelAnimationFrame(animation)
      document.removeEventListener("pointerdown", start, true)
      document.removeEventListener("pointermove", update, true)
      document.removeEventListener("pointerup", end, true)
      document.removeEventListener("pointercancel", cancel, true)
      document.removeEventListener("click", suppress, true)
      document.removeEventListener("keydown", escape, true)
      window.removeEventListener("blur", cancel)
    }
  }, [])
  return drop
}
