// Reusable signal list (spec §4). Contract: `WatchSignal[]` (the full shape the
// watches `/signals` endpoint returns — description/source_url/weight/numeric
// created_at/read 0|1). Shared by the Signals page and the watch detail view.
// Optional fields are still guarded (`description &&`, `source_url &&`).

import { useState } from "react"
import {
  Activity,
  BarChart3,
  Code,
  Globe,
  MessageSquare,
  Newspaper,
  TrendingUp,
  Users,
} from "lucide-react"
import { List, StatusBadge } from "@/design-system/patterns/workbench"
import { safeExternalURL } from "@/features/records/collection/facts"
import type { WatchSignal } from "@/lib/api"
import "./signal-feed.css"

export const SIGNAL_ICONS: Record<
  string,
  React.ComponentType<{ className?: string }>
> = {
  hiring: Users,
  hiring_surge: Users,
  funding: TrendingUp,
  company_funded: TrendingUp,
  executive_hired: Users,
  tech_change: Code,
  new_tech_adopted: Code,
  website_change: Globe,
  news: Newspaper,
  growth: BarChart3,
  social_activity: MessageSquare,
}

export function formatSignalTime(ts: number): string {
  if (!Number.isFinite(ts)) return "Time unavailable"
  const d = new Date(ts * 1000)
  const diff = Date.now() - d.getTime()
  if (diff < 0) return d.toLocaleDateString()
  if (diff < 60000) return "Just now"
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`
  return d.toLocaleDateString()
}

function SignalRow({ signal }: { signal: WatchSignal }) {
  const [open, setOpen] = useState(false)
  const source = signal.source_url && safeExternalURL(signal.source_url)
  const Icon = Object.hasOwn(SIGNAL_ICONS, signal.signal_type)
    ? SIGNAL_ICONS[signal.signal_type]
    : Activity
  const title = signal.title || signal.signal_type || "Signal"
  const detail = [signal.company, signal.source].filter(Boolean).join(" · ")
  return (
    <li className="workbench-row signal-row" data-read={signal.read ? "true" : undefined}>
      <span className="workbench-row-icon" aria-hidden="true">
        <Icon />
      </span>
      <div className="workbench-row-body signal-row-body">
        {!signal.read && <span className="sr-only">Unread: </span>}
        {signal.description ? (
          <button
            type="button"
            className="workbench-row-title"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-nav-item
          >
            {title}
          </button>
        ) : (
          <span className="workbench-row-title">{title}</span>
        )}
        {detail && <div className="workbench-row-detail">{detail}</div>}
        {open && signal.description && (
          <p className="signal-row-description">{signal.description}</p>
        )}
      </div>
      <div className="workbench-row-meta">
        {signal.weight >= 8 && <StatusBadge tone="accent">High</StatusBadge>}
        <span>{formatSignalTime(signal.created_at)}</span>
      </div>
      {source && (
        <div className="workbench-row-trailing">
          <a
            href={source}
            target="_blank"
            rel="noopener noreferrer"
            className="signal-row-source"
          >
            Source
          </a>
        </div>
      )}
    </li>
  )
}

export function SignalFeed({ signals }: { signals: WatchSignal[] }) {
  return (
    <List label="Signals">
      {signals.map((signal) => (
        <SignalRow key={signal.id} signal={signal} />
      ))}
    </List>
  )
}
