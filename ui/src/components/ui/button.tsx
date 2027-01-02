// Cairn's local shadcn/ui Base Nova button branch. See upstream/LICENSE.md.
import { Button as Primitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import type { ComponentProps } from "react"
import { shortcut } from "@/lib/bridge"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "ui-button inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap select-none transition-colors duration-100",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:brightness-105",
        secondary: "bg-secondary text-secondary-foreground hover:bg-accent",
        outline: "bg-transparent border border-border hover:bg-accent text-foreground",
        ghost:
          "bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary",
        menu: "bg-transparent text-foreground hover:bg-accent focus-visible:bg-accent justify-start w-full",
        danger: "text-destructive hover:bg-destructive/10",
        warning: "bg-caution text-background",
        destructive: "bg-destructive text-background hover:brightness-105",
        plain: "bg-transparent text-inherit",
      },
      size: {
        default: "h-[30px] px-[11px] gap-[6px]",
        sm: "h-[26px] px-2 gap-1 text-[12px]",
        icon: "size-[28px] p-0",
        compact: "size-[22px] p-0",
        row: "h-[32px] px-2 gap-[10px] font-normal",
        fluid: "min-w-0 p-0",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
)

type ButtonProps = Omit<ComponentProps<typeof Primitive>, "className"> &
  VariantProps<typeof buttonVariants> & { className?: string }

function Button({ className, size, variant, type = "button", title, ...props }: ButtonProps) {
  return (
    <Primitive
      data-slot="button"
      type={type}
      title={title && shortcut(title)}
      className={cn(buttonVariants({ size, variant }), className)}
      {...props}
    />
  )
}

function IconButton({
  label,
  title,
  size = "icon",
  variant = "ghost",
  ...props
}: ButtonProps & { label: string }) {
  return <Button size={size} variant={variant} aria-label={label} title={title ?? label} {...props} />
}
export { Button, IconButton, buttonVariants, type ButtonProps }
