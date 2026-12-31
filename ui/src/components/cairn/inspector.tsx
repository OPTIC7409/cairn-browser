import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react"
import { ChevronLeft, X, type LucideIcon } from "lucide-react"
import { Button, IconButton, Kbd } from "@/components/ui"
import { dismiss, send } from "@/lib/bridge"
import type { Action, InspectorName } from "@/lib/state"

const titles: Record<InspectorName, string> = {
  menu: "Cairn",
  protections: "Site controls",
  downloads: "Downloads and uploads",
  shortcuts: "Keyboard shortcuts",
  check: "Tab privacy check",
}

export function Inspector({
  name,
  width,
  children,
}: {
  name: InspectorName
  width: number
  children: ReactNode
}) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    ref.current?.scrollTo(0, 0)
    ref.current?.focus({ preventScroll: true })
  }, [name])
  function navigate(e: KeyboardEvent<HTMLElement>) {
    if (name !== "menu" || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(".inspector-body button:enabled"),
    )
    if (!items.length) return
    e.preventDefault()
    const selected = items.findIndex((item) => item === document.activeElement)
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End" || (selected === -1 && e.key === "ArrowUp")
          ? items.length - 1
          : (selected + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length
    items[next]?.focus()
  }
  return (
    <aside
      data-slot="inspector"
      className="inspector"
      data-panel={name}
      ref={ref}
      tabIndex={-1}
      aria-label={titles[name]}
      style={{ width }}
      onKeyDown={navigate}
    >
      <header className="inspector-head">
        {name !== "menu" && (
          <IconButton label="Back to menu" size="compact" onClick={() => send("menu")}>
            <ChevronLeft />
          </IconButton>
        )}
        <h2>{titles[name]}</h2>
        <IconButton label="Close" size="compact" onClick={dismiss}>
          <X />
        </IconButton>
      </header>
      <div className="inspector-body">{children}</div>
    </aside>
  )
}

export function MenuItem({
  icon: Icon,
  label,
  action,
  shortcut,
  disabled = false,
  destructive = false,
}: {
  icon: LucideIcon
  label: string
  action: Action
  shortcut?: string
  disabled?: boolean
  destructive?: boolean
}) {
  return (
    <Button
      variant="menu"
      size="row"
      data-slot="menu-item"
      className={destructive ? "destructive-item text-[#dfb6af]" : ""}
      onClick={() => send(action)}
      disabled={disabled}
    >
      <Icon />
      {label}
      {shortcut && <Kbd className="ms-auto">{shortcut}</Kbd>}
    </Button>
  )
}
