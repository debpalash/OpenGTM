"use client"

import { useTheme } from "@/design-system/theme/use-theme"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const safeOffset = (gap: string) => Object.fromEntries((["top", "right", "bottom", "left"] as const)
  .map(side => [side, `max(${gap}, env(safe-area-inset-${side}, 0px))`]))

const Toaster = ({ ...props }: ToasterProps) => {
  const { colorScheme } = useTheme()

  return (
    <Sonner
      theme={colorScheme}
      className="toaster group"
      // Sonner's own offsets, kept clear of a status bar, notch or home indicator.
      offset={safeOffset("24px")}
      mobileOffset={safeOffset("16px")}
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
