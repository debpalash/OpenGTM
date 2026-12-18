import { ErrorState, List, ListRow, PageContent, PageHeader, SectionHeading, Stats, ViewState } from "@/design-system/patterns/workbench"
import { useState, useEffect } from "react"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "@/lib/notify"
import { useAuth } from "@/lib/auth-context"
import { useRole } from "@/lib/automation-hooks"
import type { WatchSignal } from "@/lib/api"
import { SignalFeed } from "@/components/signal-feed"
import { RefreshCw, Loader2, Check, BarChart3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"

interface SignalPage {
  signals: WatchSignal[]
  counts: { unread: number; total: number }
  has_more?: boolean
  next_cursor?: string | null
  signal_types?: Record<string, string>
}

const defaultTypes = {
  hiring: "Hiring", funding: "Funding", tech_change: "Tech Change", website_change: "Website Update",
  news: "News Mention", growth: "Growth Signal", job_change: "Job Change", social_activity: "Social Activity",
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch("/api/signals" + path, init)
  if (!response.ok) throw new Error(response.status === 403 ? "You don’t have permission for this action." : "Signal request failed. Please try again.")
  return response.json()
}

interface SignalAnalytics {
  period_days: number
  summary: { total: number; weighted_score: number; active_accounts: number; momentum_pct: number | null }
  trend: { date: string; count: number; weight: number }[]
  by_type: { signal_type: string; count: number; weight: number }[]
  by_source: { source: string; count: number }[]
  top_accounts: { lead_id: number | null; company: string; count: number; weight: number }[]
}

interface SignalSource {
  id: string
  signal_types: string[]
  maturity: "beta" | "supported"
}

export default function SignalsPage() {
  const { activeWorkspaceId, user } = useAuth()
  const { canEdit } = useRole()
  const client = useQueryClient()
  const canScan = user?.is_admin || user?.role === "admin" || user?.role === "superadmin"
  const [filter, setFilter] = useState("all")
  const [period, setPeriod] = useState("30")
  const [showTrends, setShowTrends] = useState(false)
  const feed = useInfiniteQuery({
    queryKey: ["signals", activeWorkspaceId, "feed", filter],
    initialPageParam: undefined as string | number | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "50" })
      if (filter !== "all") params.set("signal_type", filter)
      if (typeof pageParam === "number") params.set("offset", String(pageParam))
      else if (pageParam) params.set("cursor", pageParam)
      const page = await request<SignalPage>("?" + params, { signal })
      if (!Array.isArray(page?.signals) || page.signals.some(item => !item?.id) || !Number.isFinite(page.counts?.total) || !Number.isFinite(page.counts?.unread)) {
        throw new Error("Invalid signals response")
      }
      return page
    },
    getNextPageParam: (page, pages, _param, params) => {
      if (!page.signals.length || page.has_more === false) return undefined
      // A cursor built from a missing timestamp is rejected by the signals API.
      if (page.next_cursor && page.signals.at(-1)?.created_at != null) {
        return params.includes(page.next_cursor) ? undefined : page.next_cursor
      }
      if (page.has_more) return pages.reduce((count, entry) => count + entry.signals.length, 0)
      return undefined
    },
    retry: false,
  })
  const byId = new Map<string, WatchSignal>()
  for (const page of feed.data?.pages ?? []) {
    for (const item of page.signals) byId.set(item.id, item)
  }
  const signals = [...byId.values()]
  const counts = feed.data?.pages.at(-1)?.counts
  const types = feed.data?.pages[0].signal_types ?? defaultTypes
  const unread = signals.filter(item => !item.read).map(item => item.id)
  const sourcesQuery = useQuery({
    queryKey: ["signals", activeWorkspaceId, "sources"],
    enabled: showTrends,
    queryFn: ({ signal }) => request<{ sources: SignalSource[] }>("/sources", { signal }),
    retry: false,
  })
  const sources = Array.isArray(sourcesQuery.data?.sources) ? sourcesQuery.data.sources : []
  const trends = useQuery({
    queryKey: ["signals", activeWorkspaceId, "analytics", period],
    enabled: showTrends,
    queryFn: async ({ signal }) => {
      const data = await request<SignalAnalytics>("/analytics?days=" + period, { signal })
      if (!data?.summary || ![data.summary.total, data.summary.weighted_score, data.summary.active_accounts].every(Number.isFinite) || !Array.isArray(data.by_type) || !Array.isArray(data.trend) || !Array.isArray(data.top_accounts)) {
        throw new Error("Invalid signal trends response")
      }
      return data
    },
    retry: false,
  })
  const analytics = trends.data
  const scan = useMutation({
    mutationFn: async () => {
      const data = await request<{ status: string }>("/scan", { method: "POST" })
      if (data?.status !== "started") throw new Error("Could not confirm the scan started.")
    },
    onSuccess: () => toast.success("Signal scan started"),
    onError: () => toast.error("Could not start the signal scan. Check your access and try again."),
  })
  useEffect(() => {
    if (!scan.isSuccess) return
    const timer = window.setTimeout(() => {
      void client.invalidateQueries({ queryKey: ["signals", activeWorkspaceId] })
      void client.invalidateQueries({ queryKey: ["notifications", activeWorkspaceId] })
    }, 8000)
    return () => window.clearTimeout(timer)
  }, [scan.isSuccess, scan.submittedAt, activeWorkspaceId, client])

  const markRead = useMutation({
    mutationFn: async (ids: string[]) => {
      const data = await request<{ status: string }>("/mark-read", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signal_ids: ids }),
      })
      if (data?.status !== "ok") throw new Error("Could not confirm the update.")
    },
    onSuccess: async (_, ids) => {
      toast.success(ids.length === 1 ? "1 signal marked as read" : ids.length + " signals marked as read")
      await Promise.all([
        client.invalidateQueries({ queryKey: ["signals", activeWorkspaceId, "feed"] }),
        client.invalidateQueries({ queryKey: ["notifications", activeWorkspaceId] }),
      ])
    },
    onError: () => toast.error("Could not mark signals as read. Try again."),
  })

  return (
    <div className="workbench-page">
      <PageHeader
        title="Signals"
        actions={
          canScan && <Button aria-label="Scan Now" onClick={() => scan.mutate()} disabled={scan.isPending}>
            {scan.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Scan
          </Button>
        }
      />
      <PageContent>
        <div className="signals-toolbar">
          <Select value={filter} onValueChange={(v) => setFilter(v ?? "all")}>
            <SelectTrigger aria-label="Signal type" className="w-40">
              <SelectValue>{filter === "all" ? "All types" : (types as Record<string, string>)[filter] ?? filter}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {Object.entries(types).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="ghost" aria-pressed={showTrends} onClick={() => setShowTrends(!showTrends)}>
            <BarChart3 /> Trends
          </Button>
          <span className="workbench-toolbar-spacer" />
          {counts && <>
            {counts.unread > 0 && <span className="workbench-toolbar-meta">{counts.unread} unread</span>}
            <span className="sr-only">
              {counts.total} {counts.total === 1 ? "signal" : "signals"}{filter !== "all" && " across all types"}
            </span>
          </>}
          {canEdit && unread.length > 0 && <Button variant="ghost" aria-label={`Mark read (${unread.length})`} title="Mark loaded signals as read" disabled={markRead.isPending || feed.isFetching}
            onClick={() => markRead.mutate(unread)}>
            <Check /> Mark read
          </Button>}
        </div>

        {showTrends && <section aria-label="Signal trends" className="signals-trends">
          <SectionHeading title="Signal trends" action={
            <Select value={period} onValueChange={value => setPeriod(value || "30")}>
              <SelectTrigger aria-label="Signal history period" className="w-28"><SelectValue>{period} days</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="7">7 days</SelectItem><SelectItem value="30">30 days</SelectItem><SelectItem value="90">90 days</SelectItem></SelectContent>
            </Select>
          } />
          {trends.isError ? (
            <div role="alert" className="flex items-center gap-3">Signal trends are unavailable. <Button variant="outline" disabled={trends.isFetching} onClick={() => void trends.refetch()}>Retry trends</Button></div>
          ) : !analytics ? (
            <p role="status" className="text-muted-foreground">Loading signal trends…</p>
          ) : <>
            {(analytics.summary.total > 0 || analytics.summary.momentum_pct !== null || analytics.by_type.length > 0 || analytics.trend.some(day => day.count || day.weight)) && <>
              <Stats items={[
                { label: "Signals", value: analytics.summary.total.toLocaleString() },
                { label: "Weighted intent", value: analytics.summary.weighted_score.toLocaleString() },
                { label: "Active accounts", value: analytics.summary.active_accounts.toLocaleString() },
                { label: "Momentum", value: analytics.summary.momentum_pct === null ? "New" : `${analytics.summary.momentum_pct >= 0 ? "+" : ""}${analytics.summary.momentum_pct}%` },
              ]} />
              <div className="signals-charts">
                <figure>
                  <figcaption>Daily weighted intent</figcaption>
                  <div className="signals-chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={analytics.trend}><defs><linearGradient id="signalWeight" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="var(--muted-foreground)" stopOpacity={0.25}/><stop offset="95%" stopColor="var(--muted-foreground)" stopOpacity={0}/></linearGradient></defs><CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.2}/><XAxis dataKey="date" tickFormatter={value => value.slice(5)} tick={{ fontSize: 11 }} minTickGap={24}/><YAxis tick={{ fontSize: 11 }} width={28}/><Tooltip /><Area type="monotone" dataKey="weight" stroke="var(--muted-foreground)" fill="url(#signalWeight)" /></AreaChart></ResponsiveContainer></div>
                </figure>
                <figure>
                  <figcaption>Intent by type</figcaption>
                  <div className="signals-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={analytics.by_type} layout="vertical"><XAxis type="number" hide/><YAxis type="category" dataKey="signal_type" width={85} tick={{ fontSize: 11 }}/><Tooltip /><Bar dataKey="weight" fill="var(--muted-foreground)" fillOpacity={0.45} radius={[0, 3, 3, 0]} /></BarChart></ResponsiveContainer></div>
                </figure>
              </div>
            </>}
            {!analytics.summary.total && <p className="text-muted-foreground">No signals in this period.</p>}
            {!!analytics.top_accounts.length && <div>
              <SectionHeading title="Rising intent" />
              <List label="Accounts with rising intent">
                {analytics.top_accounts.slice(0, 5).map((account, index) => <ListRow key={account.lead_id ?? index}
                  title={account.company} to={account.lead_id ? `/leads/${account.lead_id}` : undefined}
                  meta={`${account.count} signals · ${account.weight} intent`} />)}
              </List>
            </div>}
          </>}
          {!!sources.length && <p className="text-muted-foreground">
            Sources: {sources.map(source => `${source.id.replaceAll("_", " ")}${source.maturity === "beta" ? " (beta)" : ""}`).join(", ")}
          </p>}
        </section>}

        {feed.isError && !signals.length ? (
          <ErrorState error={feed.error} retry={() => feed.refetch()} />
        ) : feed.isPending ? (
          <ViewState kind="loading" title="Loading signals…" />
        ) : signals.length === 0 ? (
          <ViewState title={filter === "all" ? "No signals yet" : "No matching signals"} />
        ) : (
          <div className="flex flex-col gap-3">
            <SignalFeed signals={signals} />
            {feed.isError && <p role="alert">Could not refresh the signal feed. Showing previously loaded signals.</p>}
            {(feed.hasNextPage || feed.isError) && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  disabled={feed.isFetching || markRead.isPending}
                  onClick={() => feed.isError && !feed.isFetchNextPageError ? void feed.refetch() : void feed.fetchNextPage()}
                >
                  {feed.isFetching && <Loader2 className="animate-spin" />}
                  {feed.isError ? "Try again" : "Load more signals"}
                </Button>
              </div>
            )}
          </div>
        )}
      </PageContent>
    </div>
  )
}
