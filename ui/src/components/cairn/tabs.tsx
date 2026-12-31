import { useLayoutEffect, useRef } from "react"
import { AlertCircle, Globe2, Plus, ScanFace, X } from "lucide-react"
import { Button, IconButton } from "@/components/ui"
import { cn } from "@/lib/utils"
import { send } from "@/lib/bridge"
import type { BrowserState, Tab } from "@/lib/state"
import { CairnMark } from "./landscape"

function TabIcon({ tab }: { tab: Tab }) {
  if (tab.isolated) return <ScanFace className="isolated-mark" />
  if (tab.error) return <AlertCircle className="text-caution" />
  if (tab.home) return <CairnMark className="tab-mark" />
  return <Globe2 />
}

export function TabList({ s, vertical = false }: { s: BrowserState; vertical?: boolean }) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    strip.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [s.id, vertical, s.tabs.length])
  return (
    <div
      className={cn("tab-list", vertical && "vertical")}
      role="tablist"
      aria-label="Tabs"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      ref={strip}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault()
          send("next")
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault()
          send("previous")
        }
      }}
    >
      {s.tabs.map((tab) => {
        const active = s.id === tab.id
        return (
          <div
            data-slot="browser-tab"
            key={tab.id}
            data-drag-tab={tab.id}
            className={cn(
              "browser-tab",
              active && "current",
              tab.isolated && "isolated",
              s.pair?.includes(tab.id) && "paired",
            )}
            onAuxClick={(e) => {
              if (e.button === 1) send("close", tab.id)
            }}
          >
            <Button
              variant="plain"
              size="fluid"
              className="choose-tab justify-start"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              title={(tab.isolated ? "Isolated · " : "") + tab.title}
              onClick={() => send("select", tab.id)}
            >
              <TabIcon tab={tab} />
              <span dir="auto">{tab.title}</span>
            </Button>
            <IconButton
              size="compact"
              data-no-drag=""
              className="close-tab"
              label="Close tab"
              title={active ? "Close tab (⌘W)" : "Close tab"}
              onClick={() => send("close", tab.id)}
            >
              <X />
            </IconButton>
          </div>
        )
      })}
    </div>
  )
}

export function TabActions({ vertical = false }: { vertical?: boolean }) {
  if (!vertical)
    return (
      <IconButton label="New tab" title="New tab (⌘T)" className="new-tab" onClick={() => send("new")}>
        <Plus />
      </IconButton>
    )
  return (
    <div className="dock-tab-actions">
      <Button variant="ghost" size="sm" className="grow justify-start" onClick={() => send("new")}>
        <Plus />
        New tab
      </Button>
      <IconButton label="Open isolated tab" title="Open isolated tab (⇧⌘T)" onClick={() => send("isolated")}>
        <ScanFace />
      </IconButton>
    </div>
  )
}
