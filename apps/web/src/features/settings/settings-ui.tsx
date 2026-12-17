import type { ReactNode } from "react"
import { Label } from "@/components/ui/label"
import { SectionHeading } from "@/design-system/patterns/workbench"

/** A flat settings section: a heading, then rows. Titles only where a tab holds more than one group. */
export function Group({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-group" aria-label={title}>
      {title && <SectionHeading title={title} action={action} />}
      {children}
    </section>
  )
}

/** Label on the left, control on the right. A hint is only for secrets, cost, security or irreversible effects. */
export function Row({ label, htmlFor, hint, hintId, children }: {
  label: ReactNode
  htmlFor?: string
  hint?: ReactNode
  hintId?: string
  children: ReactNode
}) {
  return (
    <div className="settings-row">
      {htmlFor ? <Label htmlFor={htmlFor} className="settings-row-label">{label}</Label> : <span className="settings-row-label">{label}</span>}
      <div className="settings-row-control">
        {children}
        {hint && <p id={hintId} className="settings-hint">{hint}</p>}
      </div>
    </div>
  )
}

/** Buttons that finish a group, aligned with the controls above. */
export function Actions({ children }: { children: ReactNode }) {
  return <div className="settings-actions">{children}</div>
}
