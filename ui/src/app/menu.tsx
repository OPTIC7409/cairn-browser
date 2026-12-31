import {
  Columns2,
  Download,
  Eraser,
  FlaskConical,
  Keyboard,
  Minus,
  PanelsTopLeft,
  Plus,
  ScanFace,
  Search,
  ShieldCheck,
  SquarePlus,
  ZoomIn,
} from "lucide-react"
import { Button, IconButton, Kbd, Note, Section, Separator } from "@/components/ui"
import { MenuItem } from "@/components/cairn/inspector"
import type { BrowserState } from "@/lib/state"
import { send } from "@/lib/bridge"

export function BrowserMenu({ s }: { s: BrowserState }) {
  return (
    <div className="browser-menu">
      <MenuItem icon={SquarePlus} action="new" label="New tab" shortcut="⌘T" />
      <MenuItem icon={ScanFace} action="isolated" label="Open isolated tab" shortcut="⇧⌘T" />
      <Separator />
      <MenuItem
        icon={Columns2}
        action="split"
        label={s.pair ? "Exit split view" : "Split view"}
        shortcut="⇧⌘D"
      />
      <MenuItem icon={PanelsTopLeft} action="edit" label="Customize layout" shortcut="⇧⌘L" />
      <MenuItem
        icon={Search}
        action="find"
        label="Find on page"
        shortcut="⌘F"
        disabled={s.home || !!s.error}
      />
      <div className="zoom-row">
        <ZoomIn />
        Page zoom
        <div className="grow" />
        <IconButton label="Zoom out" size="compact" disabled={s.home} onClick={() => send("out")}>
          <Minus />
        </IconButton>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Actual size"
          disabled={s.home}
          onClick={() => send("actual")}
        >
          {s.zoom}%
        </Button>
        <IconButton label="Zoom in" size="compact" disabled={s.home} onClick={() => send("in")}>
          <Plus />
        </IconButton>
      </div>
      <Separator />
      <MenuItem icon={ShieldCheck} action="protections" label="Site controls" shortcut="⌘," />
      <MenuItem icon={Download} action="downloads" label="Downloads and uploads" shortcut="⇧⌘J" />
      <MenuItem icon={FlaskConical} action="check" label="Check tab isolation" />
      <MenuItem icon={Keyboard} action="shortcuts" label="Keyboard shortcuts" shortcut="⌘/" />
      <Separator />
      <MenuItem icon={Eraser} action="confirm" label="Reset session…" shortcut="⇧⌘K" destructive />
    </div>
  )
}

const shortcuts = [
  [
    "Tabs",
    [
      ["New tab", "⌘T"],
      ["Open isolated tab", "⇧⌘T"],
      ["Close tab", "⌘W"],
      ["Previous / next tab", "⇧⌘[  /  ⇧⌘]"],
      ["Split view", "⇧⌘D"],
      ["Customize layout", "⇧⌘L"],
    ],
  ],
  [
    "Browsing",
    [
      ["Focus address bar", "⌘L"],
      ["Back / forward", "⌘[  /  ⌘]"],
      ["Reload / stop", "⌘R  /  ⌘."],
      ["Find on page", "⌘F"],
      ["Zoom in / out / reset", "⌘=  /  ⌘−  /  ⌘0"],
      ["Clear current tab", "⇧⌘H"],
    ],
  ],
  [
    "Privacy",
    [
      ["Site controls", "⌘,"],
      ["Downloads and uploads", "⇧⌘J"],
      ["Reset immediately", "⇧⌘K"],
    ],
  ],
] as const

export function Shortcuts() {
  return (
    <>
      {shortcuts.map(([name, items]) => (
        <Section title={name} key={name}>
          {items.map(([action, keys]) => (
            <div key={action} className="key-row">
              {action}
              <Kbd>{keys}</Kbd>
            </div>
          ))}
        </Section>
      ))}
      <Note>
        Drag a tab into the left or right half of the page to split. Double-click a divider to reset its size.
      </Note>
    </>
  )
}
