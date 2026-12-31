import { AlertTriangle, ScanFace } from "lucide-react"
import { Button, Note } from "@/components/ui"
import { send } from "@/lib/bridge"
import type { BrowserState } from "@/lib/state"
import { LocationField } from "./location"
import { CairnMark, Landscape } from "./landscape"

export function Start({ s }: { s: BrowserState }) {
  return (
    <>
      <Landscape />
      <section className="start-content" aria-label={s.isolated ? "Isolated new tab" : "New tab"}>
        <h1>
          {s.isolated ? <ScanFace /> : <CairnMark />}
          {s.isolated ? "Isolated tab" : "Cairn"}
        </h1>
        <LocationField key={s.id} s={s} home />
        {s.rules === "failed" && (
          <Note kind="warning">WebKit could not load the privacy rules. Browsing is unavailable.</Note>
        )}
      </section>
    </>
  )
}

export function LoadError({ message }: { message: string }) {
  return (
    <section className="load-error" role="alert">
      <AlertTriangle />
      <h2>Page unavailable</h2>
      <p>{message}</p>
      <div>
        <Button onClick={() => send("reload")}>Try again</Button>
        <Button variant="secondary" onClick={() => send("home")}>
          Clear tab
        </Button>
      </div>
    </section>
  )
}
