import { Dialog as Primitive } from "@base-ui/react/dialog"
import { X } from "lucide-react"
import type { ReactNode } from "react"
import { IconButton } from "./button"

export function Dialog({
  title,
  onClose,
  children,
  description,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  description?: ReactNode
}) {
  return (
    <Primitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Primitive.Portal>
        <Primitive.Backdrop data-slot="dialog-overlay" className="dialog-overlay" />
        <Primitive.Popup data-slot="dialog-content" className="ui-dialog" finalFocus={false}>
          <header className="dialog-head">
            <Primitive.Title>{title}</Primitive.Title>
            <IconButton label="Close" size="compact" onClick={onClose}>
              <X />
            </IconButton>
          </header>
          {description && (
            <Primitive.Description className="dialog-description">{description}</Primitive.Description>
          )}
          {children}
        </Primitive.Popup>
      </Primitive.Portal>
    </Primitive.Root>
  )
}

export function DialogFooter({ children }: { children: ReactNode }) {
  return (
    <div data-slot="dialog-footer" className="dialog-actions">
      {children}
    </div>
  )
}
