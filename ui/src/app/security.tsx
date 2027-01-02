import { CircleCheck, LoaderCircle, ShieldAlert } from "lucide-react"
import { useState } from "react"
import { Button, Dialog, DialogFooter, Field, Note, Section, Separator, Switch } from "@/components/ui"
import { dismiss, send } from "@/lib/bridge"
import type { BrowserState, Permission } from "@/lib/state"

const allowed = (access: Permission) =>
  access.scripts ? (access.assets ? "Scripts and third-party resources" : "Scripts") : "Third-party resources"

export function SiteControls({ s }: { s: BrowserState }) {
  const ready = !!s.origin && !s.loading && !s.error
  const exceptions = Object.entries(s.permissions)
  return (
    <>
      <Section>
        <h3 className="site-origin selectable" dir="ltr">
          {s.origin || "New tab"}
        </h3>
        <Note>
          {s.isolated
            ? "This tab has a separate sign-in."
            : "Everyday tabs share sign-ins until reset or quit."}
        </Note>
      </Section>
      <Section title="Site permissions">
        <Field
          label="Website scripts"
          hint={
            s.scripts ? "Scripts can run on this site." : "Blocked. Some forms and sign-ins need scripts."
          }
        >
          <Switch
            label="Website scripts"
            checked={s.scripts}
            disabled={!ready}
            onChange={() => send("scripts", s.origin)}
          />
        </Field>
        <Field
          label="Third-party resources"
          hint={
            s.assets
              ? "External files allowed. Third-party cookie blocking stays on."
              : "Blocked. Some images and styles may be missing."
          }
        >
          <Switch
            label="Third-party resources"
            checked={s.assets}
            disabled={!ready || !s.assetsReady}
            onChange={() => send("assets", s.origin)}
          />
        </Field>
        <Note>
          {s.origin
            ? "Changes reload this site in every tab. Back history and unsent edits may be lost. Permissions expire on reset or quit."
            : "Open a page to allow a temporary exception."}
        </Note>
      </Section>
      {s.activity.length > 0 && (
        <Section title="Recently blocked in this tab">
          <ul className="activity">
            {s.activity.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        </Section>
      )}
      {exceptions.length > 0 && (
        <Section title="Allowed until reset or quit">
          {exceptions.map(([origin, access]) => (
            <Field key={origin} label={<bdi>{origin}</bdi>} hint={allowed(access)}>
              <Button variant="secondary" size="sm" onClick={() => send("revoke", origin)}>
                Revoke
              </Button>
            </Field>
          ))}
        </Section>
      )}
      <Section title="Browser defaults">
        <Field label="HTTPS only">
          <span>On</span>
        </Field>
        <Field label="Camera and microphone">
          <span>Denied</span>
        </Field>
        <Note>Cairn uses your device’s connection. Sites can see your network’s IP address.</Note>
      </Section>
    </>
  )
}

export function LinkDialog({ s }: { s: BrowserState }) {
  const r = s.review
  if (!r) return null
  const permission = s.permissions[r.origin]
  return (
    <Dialog
      title="Review destination"
      description={
        <span>
          From <bdi>{r.source}</bdi>
        </span>
      }
      onClose={dismiss}
    >
      <div className="link-review">
        <h3 className="site-origin selectable" dir="ltr">
          {r.origin}
        </h3>
        <div className="review-url selectable" dir="ltr">
          {r.url}
        </div>
        {r.stripped > 0 && (
          <Note>
            {r.stripped} tracking {r.stripped === 1 ? "parameter" : "parameters"} removed
          </Note>
        )}
        {permission && (
          <Note kind="warning">This site has permission to use {allowed(permission).toLowerCase()}.</Note>
        )}
        {r.download && <Note kind="warning">The link requests a download.</Note>}
        <Separator />
        <Note>
          {s.isolated ? "This tab has a separate sign-in." : "Everyday tabs share sign-ins."} A new isolated
          tab starts signed out. The destination may redirect you.
        </Note>
      </div>
      <div className="link-choices">
        {!r.newTab && <Button onClick={() => send("follow", "same")}>Open in this tab</Button>}
        {!s.isolated && (
          <Button variant={r.newTab ? "default" : "secondary"} onClick={() => send("follow", "new")}>
            Open in a new tab
          </Button>
        )}
        <Button
          variant={s.isolated && r.newTab ? "default" : "secondary"}
          onClick={() => send("follow", "isolated")}
        >
          Open isolated tab
        </Button>
        <Button variant="ghost" onClick={dismiss}>
          Stay here
        </Button>
      </div>
    </Dialog>
  )
}

export function ResetDialog() {
  return (
    <Dialog
      title="Reset session?"
      onClose={dismiss}
      description="Close all tabs and discard temporary site data, permissions, pending files, the scan key and layout changes. Files you saved stay on this device."
    >
      <DialogFooter>
        <Button variant="secondary" onClick={dismiss}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={() => send("reset")}>
          Reset session
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

const checks = [
  ["Website storage", "Temporary"],
  ["Strict mode script", "Blocked"],
  ["Everyday sign-ins", "Shared"],
  ["Isolated tab", "Separate"],
  ["Browser controls", "Separate"],
]
export function CheckPanel({ result, again }: { result: string; again: () => void }) {
  const [runs, setRuns] = useState(0)
  const passed = result === "passed"
  const desktop = typeof window !== "undefined" && !!window.cairnDesktop
  return (
    <>
      <Section>
        <Note>
          {desktop
            ? "Cairn checks four blank Firefox views for private storage, script blocking and separate tab identities. It leaves your tabs and accounts alone."
            : "Four temporary browser views load a local test page. No live sites, accounts or real tabs are involved."}
        </Note>
      </Section>
      <Section>
        <div className="check-result" role="status" key={runs}>
          {!result ? (
            <LoaderCircle className="spinner" />
          ) : passed ? (
            <CircleCheck className="text-primary" />
          ) : (
            <ShieldAlert className="text-caution" />
          )}
          {passed ? "All five checks passed" : result || "Checking…"}
        </div>
        {passed &&
          checks.map(([label, value]) => (
            <Field
              label={desktop && label === "Everyday sign-ins" ? "Everyday tab identity" : label}
              key={label}
            >
              <span>{value}</span>
            </Field>
          ))}
      </Section>
      <div className="panel-buttons">
        <Button
          variant="secondary"
          disabled={!result}
          onClick={() => {
            setRuns((n) => n + 1)
            again()
          }}
        >
          Run again
        </Button>
        <Button onClick={dismiss}>Done</Button>
      </div>
    </>
  )
}
