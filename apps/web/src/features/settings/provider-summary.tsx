import { Check, ChevronDown, Star } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { ProviderIcon } from "./provider-icon"

interface SummaryProps {
  name: string
  icon: string
  configured: boolean
  isDefault?: boolean
  dirty: boolean
  expanded: boolean
  editor: string
  onToggle(): void
}

export function ProviderSummary({ name, icon, configured, isDefault, dirty, expanded, editor, onToggle }: SummaryProps) {
  return (
    <button type="button" className="provider-summary" aria-expanded={expanded}
      aria-controls={editor} onClick={onToggle}>
      <ProviderIcon icon={icon} />
      <span className="min-w-0 flex-1 text-left font-medium">{name}</span>
      {dirty && <span className="text-xs text-muted-foreground">Draft</span>}
      {isDefault && <Badge variant="secondary"><Star className="size-3" /> Default</Badge>}
      {configured
        ? <Check className="size-4 text-[var(--t-color-green11)]" aria-label="Configured" role="img" />
        : <span className="provider-unset" role="img" aria-label="Not configured" title="Not configured" />}
      <ChevronDown aria-hidden="true" className={`size-4 text-muted-foreground ${expanded ? "rotate-180" : ""}`} />
    </button>
  )
}
