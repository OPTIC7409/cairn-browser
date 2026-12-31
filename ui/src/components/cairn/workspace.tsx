import { ArrowLeftRight, Check, FolderOpen, GripVertical, RotateCcw, Save, ScanFace, X } from "lucide-react"
import { Button, IconButton, Note, ResizableHandle, Separator } from "@/components/ui"
import { send } from "@/lib/bridge"
import { labels, movePanel, parts, positionOf, sides } from "@/lib/layout"
import { applyLayout, type Drop } from "@/lib/drag"
import type { BrowserState, Part, Side, Tab } from "@/lib/state"
import { TabActions, TabList } from "./tabs"
import { Start, LoadError } from "./start"
import { CairnMark } from "./landscape"

export function LayoutEditor({ s }: { s: BrowserState }) {
  return (
    <div data-slot="layout-editor" className="layout-editor" role="toolbar" aria-label="Customize layout">
      <span className="layout-intro">Drag to dock</span>
      {parts.map((part) => {
        const place = positionOf(s.layout, part)
        const label = place === "off" ? (part === "tabs" ? "top" : "hidden") : place
        const move = ({ off: "left", left: "right", right: "off" } as const)[place]
        return (
          <Button
            key={part}
            data-part={part}
            variant="ghost"
            size="sm"
            aria-pressed={place !== "off"}
            title={labels[part] + " · " + label + " · Drag or click to move"}
            onClick={() => applyLayout(movePanel(s.layout, part, move))}
          >
            <GripVertical />
            {labels[part]}
          </Button>
        )
      })}
      <div className="grow" />
      <Button variant="ghost" size="sm" onClick={() => send("load-layout")}>
        <FolderOpen />
        Load
      </Button>
      <Button variant="ghost" size="sm" onClick={() => send("save-layout")}>
        <Save />
        Save layout
      </Button>
      <IconButton label="Reset layout" title="Reset layout to default" onClick={() => send("defaults")}>
        <RotateCcw />
      </IconButton>
      <Separator vertical className="mx-1" />
      <Button size="sm" onClick={() => send("edit")}>
        <Check />
        Done
      </Button>
    </div>
  )
}

function WidgetBody({ part, s }: { part: Part; s: BrowserState }) {
  const file = s.files.current
  switch (part) {
    case "tabs":
      return (
        <>
          <TabList s={s} vertical />
          <TabActions vertical />
        </>
      )
    case "session":
      return (
        <div className="dock-detail">
          <strong>{s.isolated ? "Isolated tab" : "Everyday tabs"}</strong>
          <Note>{s.isolated ? "Separate sign-in" : "Sign-ins shared until reset or quit"}</Note>
          <Button variant="ghost" size="sm" onClick={() => send("isolated")}>
            <ScanFace />
            Open isolated tab
          </Button>
          <Button variant="ghost" size="sm" onClick={() => send("confirm")}>
            Reset session
          </Button>
        </div>
      )
    case "site":
      return (
        <div className="dock-detail">
          <strong dir="ltr">{s.origin || "New tab"}</strong>
          <Note>{s.scripts ? "Scripts allowed" : "Scripts blocked"}</Note>
          <Note>{s.assets ? "External resources allowed" : "Third parties blocked"}</Note>
          <Button size="sm" variant="ghost" onClick={() => send("protections")}>
            Site controls
          </Button>
        </div>
      )
    case "downloads":
      return (
        <div className="dock-detail">
          <strong>{file?.name || "No pending files"}</strong>
          {file && (
            <Note>
              {
                {
                  scanning: "Checking…",
                  receiving: "Downloading…",
                  releasing: "Verifying…",
                  review: "Review ready",
                  error: "Check interrupted",
                }[file.phase]
              }
            </Note>
          )}
          <Button size="sm" variant="ghost" onClick={() => send("downloads")}>
            {file ? "Review file" : "File checks"}
          </Button>
        </div>
      )
  }
}

function Dock({ s, side }: { s: BrowserState; side: Side }) {
  const g = s.geometry
  if (!g[side]) return null
  return (
    <>
      <aside data-dock={side} className="dock" style={{ [side]: 0, top: g.top, width: g[side] }}>
        {s.layout[side].map((part) => (
          <section data-widget={part} className="dock-item" key={part}>
            <div data-part={part} className="dock-heading" title="Drag this panel to move it">
              <GripVertical />
              {labels[part]}
              <div className="grow" />
              <IconButton
                data-no-drag=""
                size="compact"
                label={part === "tabs" ? "Move tabs to top" : "Hide " + labels[part]}
                onClick={() => applyLayout(movePanel(s.layout, part, "off"))}
              >
                <X />
              </IconButton>
            </div>
            <WidgetBody part={part} s={s} />
          </section>
        ))}
      </aside>
      <ResizableHandle
        which={side}
        layout={s.layout}
        onChange={applyLayout}
        style={{ [side]: g[side] - 6, top: g.top }}
      />
    </>
  )
}

function PaneHeading({ tab, right, s }: { tab: Tab; right: boolean; s: BrowserState }) {
  const { left, first, second, top, divider } = s.geometry
  const name = (tab.isolated ? "Isolated · " : "") + (tab.origin || tab.title)
  return (
    <div
      data-slot="pane-heading"
      className="pane-heading"
      data-current={tab.id === s.id}
      style={{ left: right ? left + first + divider : left, top, width: right ? second : first }}
    >
      <Button
        variant="plain"
        size="fluid"
        className="justify-start"
        title={name}
        onClick={() => send("select", tab.id)}
      >
        <span>{name}</span>
      </Button>
      {right ? (
        <IconButton size="compact" label="Exit split view" onClick={() => send("split")}>
          <X />
        </IconButton>
      ) : (
        <IconButton size="compact" label="Swap panes" onClick={() => send("swap")}>
          <ArrowLeftRight />
        </IconButton>
      )}
    </div>
  )
}

export function Workspace({ s, drop }: { s: BrowserState; drop: Drop | null }) {
  const g = s.geometry
  const pair = s.pair ?? [s.id]
  const modal = s.panel === "confirm" || s.panel === "review"
  return (
    <>
      {sides.map((side) => (
        <Dock key={side} s={s} side={side} />
      ))}
      {pair.map((id, i) => {
        const tab = s.tabs.find((t) => t.id === id)
        if (!tab) return null
        const right = i === 1
        const rect = {
          left: g.left + (right ? g.first + g.divider : 0),
          width: right ? g.second : g.first,
          top: g.top + g.pane_bar,
          height: g.height,
        }
        const active = tab.id === s.id
        const placeholder = s.dragging || modal
        return (
          <div key={id}>
            {s.pair && <PaneHeading s={s} tab={tab} right={right} />}
            <div data-slot="page" className="page" style={rect}>
              {placeholder ? (
                <div className="pane-placeholder" aria-hidden>
                  <CairnMark />
                </div>
              ) : active && s.error ? (
                <LoadError message={s.error} />
              ) : active && s.home ? (
                <Start s={s} />
              ) : !active && (!tab.ready || tab.error) ? (
                <Button
                  className="empty-pane"
                  variant="plain"
                  size="fluid"
                  onClick={() => send("select", id)}
                >
                  <CairnMark />
                  <span>{tab.home ? "Select this new tab" : tab.title}</span>
                </Button>
              ) : null}
            </div>
          </div>
        )
      })}
      {s.pair && (
        <ResizableHandle
          which="split"
          layout={s.layout}
          onChange={applyLayout}
          style={{ left: g.left + g.first, width: g.divider, top: g.top }}
        />
      )}
      {drop && (
        <div data-slot="drop-targets" className="drop-targets" style={{ top: g.top }}>
          <div data-hover={drop.zone === "left"}>{drop.kind === "split" ? "Split left" : "Dock left"}</div>
          {drop.kind === "panel" && (
            <div data-hover={drop.zone === "off"}>
              {drop.part === "tabs" ? "Move tabs to top" : "Hide panel"}
            </div>
          )}
          <div data-hover={drop.zone === "right"}>{drop.kind === "split" ? "Split right" : "Dock right"}</div>
        </div>
      )}
    </>
  )
}
