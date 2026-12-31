import type { Layout, Part, Side } from "./state"

export const labels: Record<Part, string> = {
  tabs: "Tabs",
  site: "Site controls",
  downloads: "Files",
  session: "Session",
}
export const parts = Object.keys(labels) as Part[]
export const sides: Side[] = ["left", "right"]
export function positionOf(layout: Layout, part: Part) {
  return sides.find((side) => layout[side].includes(part)) ?? "off"
}
export function movePanel(layout: Layout, part: Part, side: Side | "off", before?: Part): Layout {
  if (before === part) return layout
  const next = {
    ...layout,
    left: layout.left.filter((p) => p !== part),
    right: layout.right.filter((p) => p !== part),
  }
  if (side !== "off") {
    const index = before ? next[side].indexOf(before) : -1
    next[side].splice(index < 0 ? next[side].length : index, 0, part)
  }
  return next
}

export type Handle = Side | "split"
export function limits(which: Handle) {
  return which === "split"
    ? { min: 25, max: 75, step: 5, start: 50, key: "split_percent" as const }
    : {
        min: 162,
        max: 360,
        step: 12,
        start: which === "left" ? 216 : 222,
        key: which === "left" ? ("left_width" as const) : ("right_width" as const),
      }
}
export function resized(layout: Layout, which: Handle, value: number) {
  const { key, min, max } = limits(which)
  return { ...layout, [key]: Math.round(Math.min(max, Math.max(min, value))) }
}
