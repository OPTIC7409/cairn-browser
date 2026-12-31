import { useRef, useState, type KeyboardEvent } from "react"
import { CornerDownLeft, LockKeyhole, ScanFace, Search, ShieldAlert } from "lucide-react"
import { Button, IconButton, Input, InputGroup, Kbd } from "@/components/ui"
import { forgetPreview, predict, send } from "@/lib/bridge"
import type { BrowserState } from "@/lib/state"

export function LocationField({ s, home = false }: { s: BrowserState; home?: boolean }) {
  const id = home ? "search" : "address"
  const ready = s.rules === "ready"
  const [draft, setDraft] = useState<string | null>(null)
  const [hint, setHint] = useState("")
  const [focused, setFocused] = useState(false)
  const value = draft ?? (home ? "" : s.url)
  const ref = useRef<HTMLInputElement>(null)
  const preview = (text: string) => {
    setDraft(text)
    if (!text.trim()) {
      forgetPreview()
      setHint("")
      return
    }
    predict(text, setHint)
  }
  const submit = () => {
    if (value.trim()) send("go", value)
  }
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === "Enter") {
      e.preventDefault()
      submit()
    }
    if (e.key === "Escape") {
      e.stopPropagation()
      forgetPreview()
      setHint("")
      setDraft(null)
      if (!home) e.currentTarget.blur()
    }
  }
  const status = hint && (
    <span className="prediction" data-blocked={hint.startsWith("Blocked")} role="status" title={hint}>
      {hint}
    </span>
  )
  const placeholder = !ready
    ? s.rules === "failed"
      ? "Privacy rules unavailable"
      : "Preparing privacy rules…"
    : home && s.geometry.first > 445 && !s.pair
      ? "Search DuckDuckGo or enter a URL"
      : "Search or enter address"
  const field = (
    <InputGroup
      className={home ? "start-field" : "address-field"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          ref.current?.focus()
        }
      }}
    >
      {home || focused || !s.url || s.loading ? (
        <Search />
      ) : s.error ? (
        <ShieldAlert className="text-caution" />
      ) : (
        <LockKeyhole />
      )}
      <Input
        ref={ref}
        id={id}
        disabled={!ready}
        value={value}
        onValueChange={preview}
        onKeyDown={keyDown}
        placeholder={placeholder}
        aria-label={home ? "Search DuckDuckGo or enter a URL" : "Address bar"}
        onFocus={(e) => {
          setFocused(true)
          if (!home) e.currentTarget.select()
        }}
        onBlur={(e) => {
          setFocused(false)
          forgetPreview()
          setHint("")
          if (!home) {
            setDraft(null)
            e.currentTarget.scrollLeft = 0
          }
        }}
      />
      {home ? (
        <IconButton
          label="Go"
          className="submit-go"
          disabled={!ready || !value.trim()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={submit}
        >
          <CornerDownLeft />
        </IconButton>
      ) : (
        status || (!focused && !value ? <Kbd>⌘L</Kbd> : null)
      )}
    </InputGroup>
  )
  if (!home) return field
  return (
    <div data-slot="start-search">
      {field}
      <div className="search-foot">
        {status ||
          (!s.isolated && (
            <Button
              variant="plain"
              size="sm"
              className="isolated-shortcut"
              title="Open isolated tab (⇧⌘T)"
              onClick={() => send("isolated")}
            >
              <ScanFace />
              Open isolated tab
            </Button>
          ))}
      </div>
    </div>
  )
}
