import { AlertTriangle, Ban, CheckCircle2, FileDown, FileUp, LoaderCircle } from "lucide-react"
import { Button, Disclosure, Field, Note, Section } from "@/components/ui"
import { send } from "@/lib/bridge"
import type { BrowserState, ReportLine, Transfer } from "@/lib/state"

function ScanRow({ title, line }: { title: string; line: ReportLine }) {
  const Icon = { checked: CheckCircle2, blocked: Ban, incomplete: AlertTriangle }[line.level]
  return (
    <div className="scan-row" data-level={line.level}>
      <Icon aria-label={line.level} />
      <div>
        <strong>{title}</strong>
        <Note>{line.message}</Note>
      </div>
    </div>
  )
}

function FileReview({ file: f }: { file: Transfer }) {
  const cancel = (
    <Button variant="ghost" onClick={() => send("file-delete", f.id)}>
      {f.upload ? "Cancel" : "Discard"}
    </Button>
  )
  const intro = (
    <Section>
      <div className="file-info">
        {f.upload ? <FileUp /> : <FileDown />}
        <h3>
          <bdi>{f.name}</bdi>
        </h3>
      </div>
      <Note>
        {f.upload ? "Share with " : "From "}
        <bdi>{f.origin}</bdi>
      </Note>
      {f.upload && (
        <Note>Only the checked copy will be shared. Later edits to the original stay on this device.</Note>
      )}
    </Section>
  )
  if (f.phase !== "review") {
    const status =
      f.phase === "receiving"
        ? "Downloading for review…"
        : f.phase === "scanning"
          ? "Checking file…"
          : f.phase === "error"
            ? f.message
            : f.upload
              ? "Verifying the copy…"
              : "Verifying and saving…"
    return (
      <>
        {intro}
        <Section>
          <div className="check-result" role="status">
            {f.phase === "error" ? (
              <AlertTriangle className="text-caution" />
            ) : (
              <LoaderCircle className="spinner" />
            )}
            {status}
          </div>
          {f.phase !== "releasing" && cancel}
        </Section>
      </>
    )
  }
  const r = f.report
  const warn = f.level === "incomplete"
  const label =
    f.level === "blocked"
      ? "Threat detected. Release blocked."
      : warn
        ? "Some checks are incomplete"
        : "No detections reported"
  return (
    <>
      {intro}
      <Section>
        <h3 role="status" className="verdict" data-level={f.level}>
          {label}
        </h3>
        <ScanRow title="Local file check" line={r.local} />
        <ScanRow title="Local antivirus" line={r.av} />
        <ScanRow title="VirusTotal" line={r.reputation} />
        <Disclosure summary={"SHA-256 · " + r.size.toLocaleString() + " bytes"}>
          <code className="digest selectable">{r.digest}</code>
        </Disclosure>
        <div className="panel-buttons">
          {cancel}
          {f.level !== "blocked" && (
            <>
              <Button variant="secondary" onClick={() => send("file-retry", f.id)}>
                Check again
              </Button>
              <Button
                variant={warn ? "warning" : "default"}
                onClick={() => send(f.upload ? "upload-release" : "file-save", f.id)}
              >
                {(f.upload ? "Share" : "Save") + (warn ? " anyway" : f.upload ? "" : "…")}
              </Button>
            </>
          )}
        </div>
      </Section>
    </>
  )
}

export function Files({ s }: { s: BrowserState }) {
  const { enabled, current } = s.files
  return (
    <>
      {current ? (
        <FileReview file={current} />
      ) : (
        <Section title="No files awaiting review">
          <Note>
            Downloads wait here for your decision. Choose an upload using a site’s file picker to review it
            before sharing.
          </Note>
        </Section>
      )}
      <Section>
        <Field
          label="VirusTotal"
          hint={
            enabled
              ? "Fingerprint checks enabled until reset or quit."
              : "A session key enables automatic SHA-256 lookups."
          }
        >
          <Button size="sm" variant="secondary" onClick={() => send(enabled ? "vt-clear" : "vt-key")}>
            {enabled ? "Forget key" : "Set key"}
          </Button>
        </Field>
        <Note>
          With a key, Cairn sends VirusTotal the fingerprint only. It can identify a known file. File names
          and contents stay local during checks.
        </Note>
      </Section>
      <Section title="What the check covers">
        <Note>
          Cairn reads the entire file and checks common risk indicators. It also tries ClamAV when available.
          A scan can miss threats.
        </Note>
      </Section>
    </>
  )
}
