import type { ReactNode } from "react"
import { ChevronDown } from "lucide-react"

/** A keyboard-accessible section that keeps form state when folded. */
export function SectionDisclosure({ label, children, open, onOpenChange }: {
  label: ReactNode
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  return <details className="section-disclosure" open={open} onToggle={event => onOpenChange?.(event.currentTarget.open)}>
    <summary>{label}<ChevronDown aria-hidden="true" className="section-disclosure-chevron" /></summary>
    <div className="section-disclosure-content">{children}</div>
  </details>
}
