import { Separator as Primitive } from "@base-ui/react/separator"
import { shortcut } from "@/lib/bridge"
import { cn } from "@/lib/utils"
import type { ComponentProps, ReactNode } from "react"

export function Separator({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  return (
    <Primitive
      data-slot="separator"
      orientation={vertical ? "vertical" : "horizontal"}
      className={cn("shrink-0 bg-border", vertical ? "h-4 w-px" : "h-px w-full", className)}
    />
  )
}
export function Kbd({ className, children, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd data-slot="kbd" className={cn("ui-kbd", className)} {...props}>
      {typeof children === "string" ? shortcut(children) : children}
    </kbd>
  )
}
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div data-slot="field" className={cn("ui-field", className)}>
      <div className="min-w-0 grow">
        <div className="field-label">{label}</div>
        {hint && <div className="field-hint">{hint}</div>}
      </div>
      {children}
    </div>
  )
}
export function Section({
  title,
  children,
  ...props
}: Omit<ComponentProps<"section">, "title"> & { title?: ReactNode }) {
  return (
    <section data-slot="section" {...props}>
      {title && <h3 className="section-title">{title}</h3>}
      {children}
    </section>
  )
}
export function Note({
  children,
  kind = "normal",
  ...props
}: ComponentProps<"p"> & { kind?: "normal" | "warning" | "danger" }) {
  return (
    <p data-slot="note" data-kind={kind} {...props}>
      {children}
    </p>
  )
}
export function Progress({ value, label }: { value: number; label: string }) {
  return (
    <div
      className="ui-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <div style={{ width: Math.max(3, Math.min(value, 100)) + "%" }} />
    </div>
  )
}
export function Disclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details data-slot="disclosure">
      <summary>{summary}</summary>
      {children}
    </details>
  )
}
