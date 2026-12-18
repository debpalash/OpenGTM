import { Link } from "react-router-dom"
import type { AppNotification } from "@/lib/notifications"
import "./notifications.css"

type NotificationRowProps = {
  notification: AppNotification
  compact?: boolean
  onNavigate?: () => void
}

const sources = { task: "Task", workbook: "Workbook", signal: "Signal" } as const

function notificationTime(createdAt: number | null) {
  if (createdAt === null) return null
  const date = new Date(createdAt)
  if (!Number.isFinite(date.getTime())) return null
  const age = Math.max(0, Date.now() - createdAt)
  const label = age < 60_000 ? "Just now"
    : age < 3_600_000 ? `${Math.floor(age / 60_000)}m ago`
    : age < 86_400_000 ? `${Math.floor(age / 3_600_000)}h ago`
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })
  return { label, full: date.toLocaleString(), iso: date.toISOString() }
}

/** One flat row: a severity dot, the title, and when. The source is read aloud, not shown. */
export function NotificationRow({ notification, compact = false, onNavigate }: NotificationRowProps) {
  const time = notificationTime(notification.createdAt)

  const Row = compact ? "div" : "li"
  return <Row className="workbench-row gtm-notification-row" data-severity={notification.severity} data-compact={compact || undefined}>
    <span className="gtm-notification-row__dot" aria-hidden="true" />
    <div className="workbench-row-body">
      <Link to={notification.href} onClick={onNavigate} className="workbench-row-title gtm-notification-row__title" data-nav-item>
        <span className="sr-only">{notification.severity}, {sources[notification.category]}: </span>
        {notification.title}
        {notification.category === "signal" && notification.description && <span className="sr-only">. {notification.description}</span>}
      </Link>
    </div>
    {time && <time dateTime={time.iso} title={time.full} className="workbench-row-meta">{time.label}</time>}
  </Row>
}
