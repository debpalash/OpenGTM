import { ChevronDown } from "lucide-react"
import { ProviderIcon } from "./provider-icon"

interface SummaryProps {
  name: string
  icon: string
  configured: boolean
  isDefault?: boolean
  dirty: boolean
  expanded: boolean
  editor: string
  /** A quiet second line, e.g. the free tier. */
  detail?: string
  onToggle(): void
}

/** One flat row. Only what needs attention gets a label: a default, an unsaved draft, a missing key. */
export function ProviderSummary({ name, icon, configured, isDefault, dirty, expanded, editor, detail, onToggle }: SummaryProps) {
  return (
    <button type="button" className="provider-summary" aria-expanded={expanded}
      aria-controls={editor} onClick={onToggle}>
      <ProviderIcon icon={icon} />
      <span className="provider-summary-name">{name}{detail && <small>{detail}</small>}</span>
      {dirty && <span className="provider-summary-meta">Draft</span>}
      {isDefault && <span className="provider-summary-meta">Default</span>}
      {!configured && <span className="provider-summary-meta">Not set</span>}
      <ChevronDown aria-hidden="true" className={`size-4 text-muted-foreground ${expanded ? "rotate-180" : ""}`} />
    </button>
  )
}
