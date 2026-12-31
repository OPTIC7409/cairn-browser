import { Switch as Primitive } from "@base-ui/react/switch"
import { cn } from "@/lib/utils"

export function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: () => void
}) {
  return (
    <Primitive.Root
      data-slot="switch"
      aria-label={label}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      className={cn(
        "ui-switch data-checked:bg-primary data-unchecked:bg-secondary",
        "shrink-0 inline-flex items-center transition-colors",
      )}
    >
      <Primitive.Thumb
        data-slot="switch-thumb"
        className="block data-checked:translate-x-[13px] data-checked:bg-primary-foreground"
      />
    </Primitive.Root>
  )
}
