import type { ReactNode } from "react"
import { ChevronDown } from "lucide-react"

/** A keyboard-accessible section that keeps form state when folded. */
export function SectionDisclosure({ label, children, open }: {
  label: ReactNode
  children: ReactNode
  open?: boolean
}) {
  return <details className="section-disclosure" open={open}>
    <summary>{label}<ChevronDown aria-hidden="true" className="section-disclosure-chevron" /></summary>
    <div className="section-disclosure-content">{children}</div>
  </details>
}
