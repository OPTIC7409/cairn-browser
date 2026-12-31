import { useEffect } from "react"
import { Navigation, TabStrip, FindBar } from "@/components/cairn/chrome"
import { Inspector } from "@/components/cairn/inspector"
import { LayoutEditor, Workspace } from "@/components/cairn/workspace"
import { useDrag } from "@/lib/drag"
import { dismiss, send } from "@/lib/bridge"
import type { BrowserState } from "@/lib/state"
import { BrowserMenu, Shortcuts } from "./menu"
import { CheckPanel, SiteControls, LinkDialog, ResetDialog } from "./security"
import { Files } from "./files"

export function App({
  s,
  result = "",
  notice = "",
  again,
}: {
  s: BrowserState
  result?: string
  notice?: string
  again: () => void
}) {
  const drop = useDrag(s)
  const { panel, finding, editing, loading } = s
  const dialog = panel === "review" || panel === "confirm"
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.key !== "Escape" || dialog) return
      if (panel || finding) dismiss()
      else if (editing) send("edit")
      else if (loading) send("stop")
    }
    function onClick(e: PointerEvent) {
      if (panel === "menu" && e.target instanceof Element && !e.target.closest(".inspector,.chrome"))
        dismiss()
    }
    window.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onClick)
    return () => {
      window.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onClick)
    }
  }, [panel, finding, editing, loading, dialog])
  return (
    <>
      <header className="chrome">
        <TabStrip s={s} />
        <Navigation s={s} />
        {editing && <LayoutEditor s={s} />}
        {finding && <FindBar />}
      </header>
      <main aria-label="Workspace">
        <Workspace s={s} drop={drop} />
      </main>
      {panel && panel !== "review" && panel !== "confirm" && (
        <Inspector key={panel} name={panel} width={s.geometry.inspector}>
          {panel === "menu" && <BrowserMenu s={s} />}
          {panel === "shortcuts" && <Shortcuts />}
          {panel === "protections" && <SiteControls s={s} />}
          {panel === "downloads" && <Files s={s} />}
          {panel === "check" && <CheckPanel result={result} again={again} />}
        </Inspector>
      )}
      {panel === "review" && <LinkDialog s={s} />}
      {panel === "confirm" && <ResetDialog />}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
    </>
  )
}
