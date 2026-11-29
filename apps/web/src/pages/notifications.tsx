import { useState } from "react"
import { Bell, Check, CircleAlert, RefreshCw } from "lucide-react"
import { NotificationRow } from "@/components/notifications/notification-row"
import { useNotifications } from "@/lib/notifications"
import type { AppNotification } from "@/lib/notifications"
import "@/components/notifications/notifications.css"

type Filter = "all" | AppNotification["severity"]

export default function NotificationsPage() {
  const query = useNotifications()
  const [filter, setFilter] = useState<Filter>("all")
  const notifications = query.data ?? []
  const critical = notifications.filter(item => item.severity === "critical").length
  const urgent = notifications.filter(item => item.severity === "urgent").length
  const visible = notifications
    .filter(item => filter === "all" || item.severity === filter)
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))

  return <div className="gtm-attention">
    <header className="gtm-attention__header">
      <h1>Notifications</h1>
    </header>

    <section className="gtm-attention__feed" aria-label="Recent attention items">
      <div className="gtm-attention__feed-heading">
        <h2>Recent activity</h2>
        <button type="button" className="gtm-attention__refresh" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw size={15} className={query.isFetching ? "gtm-attention__spinning" : ""} aria-hidden="true" />
          {query.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <div className="gtm-attention__toolbar">
        <div className="gtm-attention__filters" role="group" aria-label="Filter by severity">
          {(["all", "critical", "urgent"] as const).map(option => <button key={option} type="button" title={option === "critical" ? "Failed tasks and workbooks" : option === "urgent" ? "High-intent signals" : undefined} aria-pressed={filter === option}
            onClick={() => setFilter(option)} className="gtm-attention__filter">
            {option === "all" ? "All" : option === "critical" ? "Critical" : "Urgent"}
            {!query.isPending && !query.isError && <span className="gtm-attention__filter-count">{option === "all" ? notifications.length : option === "critical" ? critical : urgent}</span>}
          </button>)}
        </div>
      </div>
      {query.isPending ? <div className="gtm-attention__state" role="status">
        <span className="gtm-attention__state-icon"><Bell size={21} aria-hidden="true" /></span><h3>Looking for recent items…</h3>
      </div> : query.isError ? <div className="gtm-attention__state" role="alert">
        <span className="gtm-attention__state-icon"><CircleAlert size={21} aria-hidden="true" /></span><h3>We couldn’t load your recent items.</h3>
        <button type="button" className="gtm-attention__state-action" onClick={() => void query.refetch()} disabled={query.isFetching}>Try again</button>
      </div> : visible.length === 0 ? <div className="gtm-attention__state">
        <span className="gtm-attention__state-icon"><Check size={21} aria-hidden="true" /></span>
        <h3>{notifications.length === 0 ? "All clear for now." : `No ${filter} items right now.`}</h3>
        {notifications.length > 0 && <button type="button" className="gtm-attention__state-action" onClick={() => setFilter("all")}>View all items</button>}
      </div> : <div className="gtm-attention__list">{visible.map(notification => <NotificationRow key={notification.id} notification={notification} />)}</div>}
    </section>
  </div>
}
