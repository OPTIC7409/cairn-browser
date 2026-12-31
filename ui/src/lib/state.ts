// The Rust process owns browser state. None of these values are stored by the shell.
export type Part = "tabs" | "site" | "session" | "downloads"
export type Side = "left" | "right"
export type Panel = "menu" | "protections" | "downloads" | "shortcuts" | "check" | "confirm" | "review"
export type InspectorName = Exclude<Panel, "confirm" | "review">
export type Layout = {
  version: 1
  left: Part[]
  right: Part[]
  left_width: number
  right_width: number
  split_percent: number
  split: boolean
}
export type Geometry = {
  top: number
  left: number
  right: number
  first: number
  second: number
  height: number
  divider: number
  pane_bar: number
  inspector: number
}
export type Tab = {
  id: number
  title: string
  isolated: boolean
  origin: string | null
  home: boolean
  ready: boolean
  error: string | null
}
export type Permission = { scripts: boolean; assets: boolean }
export type Review = {
  source: string
  url: string
  origin: string
  stripped: number
  newTab: boolean
  download: boolean
}
export type Level = "checked" | "blocked" | "incomplete"
export type ReportLine = { level: Level; message: string }
export type Report = {
  size: number
  digest: string
  local: ReportLine
  av: ReportLine
  reputation: ReportLine
}
export type Transfer = { id: number; name: string; origin: string; upload: boolean } & (
  | { phase: "receiving" | "scanning" | "releasing" }
  | { phase: "error"; message: string }
  | { phase: "review"; report: Report; level: Level }
)
export type BrowserState = {
  tabs: Tab[]
  id: number
  isolated: boolean
  url: string
  origin: string
  home: boolean
  error: string | null
  rules: "ready" | "starting" | "failed"
  loading: boolean
  progress: number
  back: boolean
  forward: boolean
  zoom: number
  finding: boolean
  panel: Panel | null
  layout: Layout
  geometry: Geometry
  pair: [number, number] | null
  editing: boolean
  dragging: boolean
  scripts: boolean
  assets: boolean
  assetsReady: boolean
  permissions: Record<string, Permission>
  activity: string[]
  review: Review | null
  files: { enabled: boolean; current: Transfer | null }
}
export type Action =
  | "title-region"
  | "new"
  | "isolated"
  | "reset"
  | "home"
  | "select"
  | "close"
  | "next"
  | "previous"
  | "go"
  | "follow"
  | "scripts"
  | "assets"
  | "revoke"
  | "protections"
  | "shortcuts"
  | "confirm"
  | "menu"
  | "check"
  | "downloads"
  | "layout"
  | "defaults"
  | "edit"
  | "drag"
  | "reorder"
  | "split"
  | "split-at"
  | "load-layout"
  | "save-layout"
  | "swap"
  | "vt-key"
  | "vt-clear"
  | "file-delete"
  | "file-save"
  | "file-retry"
  | "upload-release"
  | "location"
  | "find"
  | "dismiss"
  | "back"
  | "forward"
  | "reload"
  | "stop"
  | "in"
  | "out"
  | "actual"
  | "match"
  | "reverse"
