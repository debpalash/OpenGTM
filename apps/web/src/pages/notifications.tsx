import { useState } from "react"
import { RefreshCw } from "lucide-react"
import { NotificationRow } from "@/components/notifications/notification-row"
import { useNotifications } from "@/lib/notifications"
import type { AppNotification } from "@/lib/notifications"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState, List, PageContent, PageHeader, ViewState } from "@/design-system/patterns/workbench"
import "@/components/notifications/notifications.css"

type Filter = "all" | AppNotification["severity"]

const FILTERS: { id: Filter; label: string; title?: string }[] = [
  { id: "all", label: "All" },
  { id: "critical", label: "Critical", title: "Failed tasks and workbooks" },
  { id: "urgent", label: "Urgent", title: "High-intent signals" }
]

export default function NotificationsPage() {
  const query = useNotifications()
  const [filter, setFilter] = useState<Filter>("all")
  const notifications = query.data ?? []
  const visible = notifications.filter(item => filter === "all" || item.severity === filter)
  const count = (id: Filter) => id === "all" ? notifications.length : notifications.filter(item => item.severity === id).length

  return <div className="workbench-page">
    <PageHeader title="Notifications" actions={
      <Button variant="ghost" size="icon" onClick={() => void query.refetch()} disabled={query.isFetching}
        aria-label={query.isFetching ? "Refreshing…" : "Refresh"} title="Refresh">
        <RefreshCw className={query.isFetching ? "animate-spin" : undefined} aria-hidden="true" />
      </Button>
    } />
    <PageContent>
      {notifications.length > 0 && <div className="gtm-attention__filters" role="group" aria-label="Filter by severity">
        {FILTERS.map(option => <button key={option.id} type="button" title={option.title} aria-pressed={filter === option.id}
          onClick={() => setFilter(option.id)} className="gtm-attention__filter">
          {option.label}
          {!query.isPending && !query.isError && <span className="gtm-attention__filter-count">{count(option.id)}</span>}
        </button>)}
      </div>}
      {query.isPending ? <div className="space-y-2" role="status" aria-label="Loading notifications">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-11" />)}
      </div> : query.isError ? <ErrorState title="Could not load notifications" retry={() => void query.refetch()} />
      : visible.length === 0 ? <ViewState title={notifications.length === 0 ? "All clear" : `No ${filter} items`}
        action={notifications.length > 0 ? <Button variant="outline" onClick={() => setFilter("all")}>View all</Button> : undefined} />
      : <List label="Recent attention items">{visible.map(notification => <NotificationRow key={notification.id} notification={notification} />)}</List>}
    </PageContent>
  </div>
}
