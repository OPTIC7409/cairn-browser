import { useLayoutEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  Ellipsis,
  House,
  PanelsTopLeft,
  RotateCw,
  ShieldCheck,
  ShieldEllipsis,
  X,
  Search,
} from "lucide-react"
import { IconButton, Input, InputGroup, Progress, Separator } from "@/components/ui"
import { send, dismiss } from "@/lib/bridge"
import type { BrowserState } from "@/lib/state"
import { LocationField } from "./location"
import { TabActions, TabList } from "./tabs"

function TitleSpace() {
  const space = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (window.cairnDesktop) return
    const el = space.current!
    const update = () => {
      const { left, right } = el.getBoundingClientRect()
      send("title-region", JSON.stringify([left, window.innerWidth - right]))
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    observer.observe(el.parentElement!)
    update()
    return () => observer.disconnect()
  }, [])
  return <div className="strip-space" ref={space} aria-hidden="true" />
}

export function TabStrip({ s }: { s: BrowserState }) {
  const docked =
    (s.geometry.left > 0 && s.layout.left.includes("tabs")) ||
    (s.geometry.right > 0 && s.layout.right.includes("tabs"))
  return (
    <div data-slot="tab-strip" className="tab-strip">
      {!docked && <TabList s={s} />}
      <TabActions />
      <TitleSpace />
      <div className="strip-tools">
        <IconButton
          aria-pressed={!!s.pair}
          label="Split view"
          title="Split view (⇧⌘D)"
          onClick={() => send("split")}
        >
          <Columns2 />
        </IconButton>
        <IconButton
          aria-pressed={s.editing}
          label="Customize layout"
          title="Customize layout (⇧⌘L)"
          onClick={() => send("edit")}
        >
          <PanelsTopLeft />
        </IconButton>
      </div>
    </div>
  )
}

export function Navigation({ s }: { s: BrowserState }) {
  const custom = s.scripts || s.assets
  const permission = custom ? "Custom permissions" : "Strict mode"
  return (
    <nav data-slot="navigation" className="navigation" aria-label="Navigation">
      <div className="nav-actions">
        <IconButton label="Back" title="Back (⌘[)" disabled={!s.back} onClick={() => send("back")}>
          <ArrowLeft />
        </IconButton>
        <IconButton
          label="Forward"
          title="Forward (⌘])"
          disabled={!s.forward}
          onClick={() => send("forward")}
        >
          <ArrowRight />
        </IconButton>
        <IconButton
          label={s.loading ? "Stop loading" : "Reload"}
          title={s.loading ? "Stop loading (⌘.)" : "Reload (⌘R)"}
          disabled={s.home}
          onClick={() => send(s.loading ? "stop" : "reload")}
        >
          {s.loading ? <X /> : <RotateCw />}
        </IconButton>
        <IconButton
          label="Clear tab and go home"
          title="Clear this tab and go home (⇧⌘H)"
          disabled={s.home}
          onClick={() => send("home")}
        >
          <House />
        </IconButton>
      </div>
      <LocationField key={s.id} s={s} />
      <div className="nav-actions">
        <IconButton
          label="Site controls"
          aria-pressed={s.panel === "protections"}
          title={permission + " · Site controls (⌘,)"}
          onClick={() => send("protections")}
          className={custom ? "text-caution aria-pressed:text-caution" : undefined}
        >
          {custom ? <ShieldEllipsis /> : <ShieldCheck />}
        </IconButton>
        <IconButton
          label="Downloads and uploads"
          title="Downloads and uploads (⇧⌘J)"
          aria-pressed={s.panel === "downloads"}
          className="relative"
          onClick={() => send("downloads")}
        >
          <Download />
          {s.files.current && <i className="file-indicator" />}
        </IconButton>
        <Separator vertical className="mx-1" />
        <IconButton label="Browser menu" aria-pressed={s.panel === "menu"} onClick={() => send("menu")}>
          <Ellipsis />
        </IconButton>
      </div>
      {s.loading && <Progress value={s.progress} label="Loading page" />}
    </nav>
  )
}

export function FindBar() {
  const [value, setValue] = useState("")
  const match = (reverse = false) => {
    if (value) send(reverse ? "reverse" : "match", value)
  }
  return (
    <div data-slot="find" className="find-bar">
      <InputGroup>
        <Search />
        <Input
          id="find"
          placeholder="Find on page"
          aria-label="Find on page"
          value={value}
          onValueChange={setValue}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === "Enter") match(e.shiftKey)
          }}
        />
      </InputGroup>
      <IconButton label="Previous match" disabled={!value} onClick={() => match(true)}>
        <ChevronUp />
      </IconButton>
      <IconButton label="Next match" disabled={!value} onClick={() => match()}>
        <ChevronDown />
      </IconButton>
      <IconButton label="Close find bar" onClick={dismiss}>
        <X />
      </IconButton>
    </div>
  )
}
