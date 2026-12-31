import type { CSSProperties } from "react"
import { limits, resized, type Handle } from "@/lib/layout"
import type { Layout } from "@/lib/state"

export function ResizableHandle({
  which,
  layout,
  onChange,
  style,
}: {
  which: Handle
  layout: Layout
  onChange: (l: Layout) => void
  style: CSSProperties
}) {
  const { min, max, key, step, start } = limits(which)
  const label = which === "split" ? "Resize panes" : "Resize " + which + " panels"
  return (
    <div
      data-slot="resizable-handle"
      data-resize={which}
      style={style}
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={label + " · Double-click to reset"}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={layout[key]}
      aria-valuetext={layout[key] + (which === "split" ? "% left" : " pixels")}
      onDoubleClick={() => onChange(resized(layout, which, start))}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return
        e.preventDefault()
        const delta = (which === "right" ? -1 : 1) * (e.key === "ArrowLeft" ? -step : step)
        onChange(resized(layout, which, e.key === "Home" ? min : e.key === "End" ? max : layout[key] + delta))
      }}
    />
  )
}
