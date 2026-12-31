import { Input as Primitive } from "@base-ui/react/input"
import { cn } from "@/lib/utils"
import type { ComponentProps, ReactNode } from "react"

export function Input({
  className,
  ...props
}: Omit<ComponentProps<typeof Primitive>, "className"> & { className?: string }) {
  return (
    <Primitive
      data-slot="input"
      type="text"
      autoCorrect="off"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      dir="ltr"
      className={cn("min-w-0 flex-1 bg-transparent h-full", className)}
      {...props}
    />
  )
}

export function InputGroup({
  children,
  className,
  ...props
}: ComponentProps<"div"> & { children: ReactNode }) {
  return (
    <div
      data-slot="input-group"
      className={cn("ui-input-group flex min-w-0 items-center gap-2", className)}
      {...props}
    >
      {children}
    </div>
  )
}
