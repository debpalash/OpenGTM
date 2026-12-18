import { useMemo, useState, type ReactNode } from "react"
import type { UseQueryResult } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { ErrorState, PageContent, PageHeader, SectionHeading, Stats } from "@/design-system/patterns/workbench"
import { Button } from "@/components/ui/button"
import { analyticsRegionState } from "@/lib/analytics-state"
import { Database } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import type { AnalyticsOverview } from "@/lib/api"
import {
  useAnalyticsOverview, useAnalyticsPipeline,
  useAnalyticsCollection, useAnalyticsEnrichment, useAnalyticsLLM,
} from "@/lib/hooks"
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area,

} from "recharts"

// ── Shared ───────────────────────────────────────────────────────
const TIER_COLORS: Record<string, string> = { hot: "var(--gtm-danger)", warm: "var(--gtm-warning)", cold: "var(--gtm-link)", unqualified: "var(--muted-foreground)" }
const STATUS_COLORS: Record<string, string> = { new: "var(--gtm-chart-purple)", contacted: "var(--gtm-link)", qualified: "var(--gtm-success)", negotiating: "var(--gtm-warning)", converted: "var(--gtm-success)", dead: "var(--muted-foreground)" }
const tt = { contentStyle: { backgroundColor: "var(--color-popover)", border: "1px solid var(--color-border)", borderRadius: "6px", fontSize: "11px", color: "var(--color-foreground)", boxShadow: "0 4px 12px rgba(0,0,0,.15)" }, cursor: { stroke: "var(--color-muted-foreground)", strokeWidth: 1, strokeDasharray: "4 4" } }
const fmt = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n)

// ── Section (flat: heading on the page, content below) ──────────
function Panel({ title, children, className = "", badge }: {
  title: string; children: React.ReactNode; className?: string; badge?: string
}) {
  return (
    <section className={`min-w-0 space-y-3 ${className}`}>
      <SectionHeading title={title} action={badge ? <span className="text-[13px] text-muted-foreground tabular-nums">{badge}</span> : undefined} />
      <div>{children}</div>
    </section>
  )
}

// ── Inline bar (horizontal coverage) ─────────────────────────────
function InlineBar({ label, count, pct }: { label: string; count: number; pct: number }) {
  return (
    <div className="flex items-center gap-3 text-[13px]">
      <span className="w-20 text-muted-foreground truncate">{label}</span>
      <div className="flex-1 h-1.5 bg-[var(--gtm-well)] rounded-full overflow-hidden">
        <div className="h-full rounded-full bg-[var(--chart-1)]" style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <span className="w-10 text-right tabular-nums">{count}</span>
      <span className="w-10 text-right text-muted-foreground tabular-nums">{pct}%</span>
    </div>
  )
}

// Charts: thin quiet axes, no gridlines but a faint baseline set, calm bars.
const axisX = { tickLine: false, axisLine: { stroke: "var(--gtm-grid-line)" }, tick: { fontSize: 12, fill: "var(--color-muted-foreground)" } } as const
const axisY = { tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--color-muted-foreground)" } } as const
const gridLines = { vertical: false, stroke: "var(--gtm-grid-line)" } as const

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground" aria-hidden="true">
      {items.map(item => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: item.color }} />{item.label}
        </li>
      ))}
    </ul>
  )
}

// ═══════════════════════════════════════════════════════════════
//  ANALYTICS v2 — MAIN PAGE
// ═══════════════════════════════════════════════════════════════

export default function AnalyticsPage() {
  const overviewQuery = useAnalyticsOverview()
  const { data: overview } = overviewQuery
  const pipelineQuery = useAnalyticsPipeline()
  const { data: pipeline } = pipelineQuery
  const collectionQuery = useAnalyticsCollection()
  const { data: collection } = collectionQuery
  const enrichmentQuery = useAnalyticsEnrichment()
  const { data: enrichment } = enrichmentQuery
  const llmQuery = useAnalyticsLLM()
  const { data: llm } = llmQuery
  // The default view is the current model (shared records and workbook activity). The legacy-lead view is a
  // secondary scope, offered only when the workspace has legacy rows. A backend without the new fields
  // (records absent) can only show the legacy view, as before.
  const [chosenScope, setChosenScope] = useState<"current" | "legacy">("current")
  const hasCurrent = overview?.records !== undefined
  const hasLegacy = overview?.legacy ? overview.legacy.present : true
  const scope: "current" | "legacy" = !hasCurrent ? "legacy" : !hasLegacy ? "current" : chosenScope
  const allRequests = [overviewQuery, pipelineQuery, collectionQuery, enrichmentQuery, llmQuery]
  // The current view reads the overview alone, so the legacy sections' failures must not affect it.
  const requests = scope === "current" && hasCurrent ? [overviewQuery] : allRequests
  // The overview determines the scope. A fast legacy response must not briefly switch the dashboard.
  const awaitingScope = overview === undefined && !overviewQuery.isError
  const allUnavailable = requests.every(query => query.data === undefined && query.isError)
  const staleCount = requests.filter(query => query.data !== undefined && query.isError).length
  const retry = () => { for (const query of requests) void query.refetch() }
  const retryFailed = () => { for (const query of requests) if (query.isError) void query.refetch() }

  // ── Derived data ──
  const funnelData = useMemo(() => {
    if (!pipeline?.statuses) return []
    const order = ["new", "contacted", "qualified", "negotiating", "converted", "dead"]
    return order.filter(s => (pipeline.statuses[s] || 0) > 0)
      .map(s => ({ status: s.charAt(0).toUpperCase() + s.slice(1), count: pipeline.statuses[s] || 0, fill: STATUS_COLORS[s] || "var(--muted-foreground)" }))
  }, [pipeline])

  const tierData = useMemo(() => {
    if (!overview?.tiers) return []
    return Object.entries(overview.tiers).filter(([, v]) => v > 0).map(([k, v]) => ({ name: k, value: v, fill: TIER_COLORS[k] || "var(--muted-foreground)" }))
  }, [overview])

  const scoreDist = useMemo(() => enrichment?.score_distribution?.map(d => ({ range: d.range, count: d.count })) || [], [enrichment])
  const sourceData = useMemo(() => enrichment?.source_quality?.slice(0, 8).map(s => ({ ...s, source: s.source.replace("job:", "").slice(0, 14) })) || [], [enrichment])

  // Intelligent computed metrics
  const totalLeads = overview?.total_leads || 0
  const enrichRate = overview?.enrichment ? Math.round(((overview.enrichment.with_email + overview.enrichment.with_phone + overview.enrichment.with_website) / (overview.enrichment.total * 3 || 1)) * 100) : 0
  const dataQuality = overview?.enrichment ? Math.round(((overview.enrichment.with_email + overview.enrichment.with_contact + overview.enrichment.with_linkedin) / (overview.enrichment.total * 3 || 1)) * 100) : 0
  const conversionRate = pipeline?.statuses ? Math.round(((pipeline.statuses["qualified"] || 0) + (pipeline.statuses["converted"] || 0)) / (totalLeads || 1) * 100) : 0
  const avgLeadsPerJob = collection?.avg_leads_per_job || 0
  // Avoid a misleading "0%" when a real (but tiny vs the total) count exists.
  const softPct = (pct: number, count: number) => (pct <= 0 && count > 0 ? "<1%" : `${pct}%`)
  const qualifiedCount = (pipeline?.statuses?.["qualified"] || 0) + (pipeline?.statuses?.["converted"] || 0)

  if (allUnavailable) return <div className="workbench-page"><PageHeader title="Analytics" /><PageContent width="wide"><ErrorState title="Analytics is temporarily unavailable" error={requests.find(query => query.isError)?.error} retry={retry} /></PageContent></div>
  if (awaitingScope) return (
    <div className="workbench-page" role="status" aria-label="Loading analytics">
      <PageHeader title="Analytics" />
      <PageContent width="wide">
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-2">
          {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-14 rounded-lg" />)}
        </div>
        <Skeleton className="h-52 rounded-lg" />
        <span className="sr-only">Loading analytics…</span>
      </PageContent>
    </div>
  )

  return (
    <div className="workbench-page">
      <PageHeader
        title="Analytics"
        actions={hasCurrent && hasLegacy ? (
          <div role="group" aria-label="Analytics scope" className="flex items-center gap-1">
            <Button variant="ghost" aria-pressed={scope === "current"} onClick={() => setChosenScope("current")} className="aria-pressed:bg-[var(--gtm-well)] aria-pressed:text-foreground text-muted-foreground">Workspace</Button>
            <Button variant="ghost" aria-pressed={scope === "legacy"} onClick={() => setChosenScope("legacy")} className="aria-pressed:bg-[var(--gtm-well)] aria-pressed:text-foreground text-muted-foreground">Legacy leads ({fmt(overview?.legacy?.leads ?? 0)})</Button>
          </div>
        ) : undefined}
      />
      <PageContent width="wide">
        {staleCount > 0 && <div className="overview-notice" role="alert">Refresh failed. Showing older data for {staleCount} {staleCount === 1 ? "section" : "sections"}. <button type="button" onClick={retryFailed}>Retry</button></div>}

        {scope === "current" && overview && <CurrentModelView overview={overview} />}
        {scope === "legacy" && <>
        <details className="analytics-data-tables"><summary>Data tables</summary><div>
          <AnalyticsTable title="Pipeline stages" columns={["Stage","Leads"]} rows={funnelData.map(row=>[row.status,row.count])} query={pipelineQuery}/>
          <AnalyticsTable title="Score tiers" columns={["Tier","Leads"]} rows={tierData.map(row=>[row.name,row.value])} query={overviewQuery}/>
          <AnalyticsTable title="Leads collected by day" columns={["Day","Leads"]} rows={collection?.leads_by_day.map(row=>[row.day,row.count])??[]} query={collectionQuery}/>
          <AnalyticsTable title="Score distribution" columns={["Range","Leads"]} rows={scoreDist.map(row=>[row.range,row.count])} query={enrichmentQuery}/>
          <AnalyticsTable title="Jobs and leads by day" columns={["Day","Jobs","Leads","Completed jobs"]} rows={collection?.jobs_by_day.map(row=>[row.day,row.jobs,row.leads,row.completed])??[]} query={collectionQuery}/>
          <AnalyticsTable title="LLM usage by day" columns={["Day","Tokens","Calls","Providers"]} rows={llm?.by_day.map(row=>[row.day,row.tokens,row.calls,row.providers])??[]} query={llmQuery}/>
        </div></details>
        {/* ── KPI figures ── */}
        <Region query={overviewQuery} label="Summary metrics" emptyHint="" loadingHeight="h-20">{() => (
          <Stats items={[
            { label: "Total leads", value: fmt(totalLeads), note: overview?.leads_this_week ? `${overview.leads_this_week > 0 ? "+" : ""}${overview.leads_this_week} wk` : `${overview?.leads_this_month || 0} this month` },
            { label: "Avg score", value: overview?.avg_score || 0, note: `${overview?.tiers?.hot || 0} hot` },
            { label: "Email rate", value: softPct(overview?.enrichment?.email_pct || 0, overview?.enrichment?.with_email || 0), note: `${fmt(overview?.enrichment?.with_email || 0)} verified` },
            { label: "Conversion", value: pipeline ? softPct(conversionRate, qualifiedCount) : "—", note: pipeline ? `${fmt(qualifiedCount)} qualified` : pipelineQuery.isError ? "Pipeline unavailable" : "Loading pipeline" },
            { label: "Data quality", value: softPct(dataQuality, overview?.enrichment?.with_contact || 0) },
            { label: "Job success", value: `${overview?.jobs?.success_rate || 0}%`, note: `${overview?.jobs?.completed || 0}/${overview?.jobs?.total || 0} done` },
          ]} />
        )}</Region>

        {/* ── Row 2: Coverage Gauges + Pipeline + Tiers ── */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-10 gap-y-8">

          {/* Enrichment Coverage Gauges */}
          <Panel title="Coverage" className="lg:col-span-4" badge={overview ? `${enrichRate}% avg` : undefined}>
            <Region query={overviewQuery} label="Enrichment coverage" isEmpty={o => o.total_leads === 0} emptyHint="No leads" loadingHeight="h-40">{(overview) => (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <InlineBar label="Email" count={overview.enrichment.with_email} pct={overview.enrichment.email_pct} />
                  <InlineBar label="Phone" count={overview.enrichment.with_phone} pct={overview.enrichment.phone_pct} />
                  <InlineBar label="Website" count={overview.enrichment.with_website} pct={overview.enrichment.website_pct} />
                  <InlineBar label="Contact" count={overview.enrichment.with_contact} pct={overview.enrichment.contact_pct} />
                  <InlineBar label="LinkedIn" count={overview.enrichment.with_linkedin} pct={Math.round((overview.enrichment.with_linkedin / (overview.enrichment.total || 1)) * 100)} />
                </div>
                {overview.email_confidence && Object.keys(overview.email_confidence).length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {Object.entries(overview.email_confidence).map(([k, v]) => (
                      <Badge key={k} variant={k === "smtp_verified" ? "default" : "secondary"} className="text-xs px-1 py-0">
                        {k}: {v}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )}</Region>
          </Panel>

          {/* Pipeline Funnel */}
          <Panel title="Pipeline" className="lg:col-span-4" badge={pipeline ? `${funnelData.length} stages` : undefined}>
            <Region query={pipelineQuery} label="Pipeline funnel" isEmpty={p => !Object.values(p.statuses).some(v => v > 0)} emptyHint="No leads" loadingHeight="h-40">{() => (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={funnelData} layout="vertical" margin={{ left: 10, right: 10 }}>
                  <CartesianGrid {...gridLines} />
                  <XAxis type="number" tick={{ fontSize: 12, fill: "var(--color-muted-foreground)" }} />
                  <YAxis dataKey="status" type="category" width={80} tick={{ fontSize: 12, fill: "var(--color-muted-foreground)" }} />
                  <Tooltip {...tt} />
                  <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                    {funnelData.map((e, i) => <Cell key={i} fill={e.fill} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}</Region>
          </Panel>

          {/* Tier Distribution */}
          <Panel title="Tiers" className="lg:col-span-4">
            <Region query={overviewQuery} label="Score tiers" isEmpty={o => !Object.values(o.tiers).some(v => v > 0)} emptyHint="No scored leads" loadingHeight="h-40">{() => (
              <div className="flex items-center gap-3">
                <ResponsiveContainer width="50%" height={160}>
                  <PieChart>
                    <Pie data={tierData} cx="50%" cy="50%" innerRadius={35} outerRadius={55} paddingAngle={3} dataKey="value">
                      {tierData.map((e, i) => <Cell key={i} fill={e.fill} />)}
                    </Pie>
                    <Tooltip {...tt} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="space-y-2 flex-1">
                  {tierData.map(t => {
                    const pct = Math.round((t.value / totalLeads) * 100)
                    return (
                      <div key={t.name} className="space-y-0.5">
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex items-center gap-1.5">
                            <div className="size-2 rounded-full" style={{ backgroundColor: t.fill }} />
                            <span className="capitalize text-muted-foreground">{t.name}</span>
                          </div>
                          <span className="font-medium tabular-nums">{t.value} <span className="text-muted-foreground">({pct}%)</span></span>
                        </div>
                        <div className="h-1 bg-[var(--gtm-well)] rounded-full overflow-hidden">
                          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: t.fill }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}</Region>
          </Panel>
        </div>

        {/* ── Row 3: Trends (leads + scores) ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-8">
          <Panel title="Leads collected · 30d" badge={collection?.leads_by_day ? `${collection.leads_by_day.reduce((s, d) => s + d.count, 0)} total` : undefined}>
            <Region query={collectionQuery} label="Lead collection" isEmpty={c => c.leads_by_day.length === 0} emptyHint="No leads" loadingHeight="h-40">{(collection) => (
              <ResponsiveContainer width="100%" height={160}>
                <AreaChart data={collection.leads_by_day}>
                  <defs><linearGradient id="gl" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="var(--gtm-chart-purple)" stopOpacity={0.3} /><stop offset="95%" stopColor="var(--gtm-chart-purple)" stopOpacity={0} /></linearGradient></defs>
                  <CartesianGrid {...gridLines} />
                  <XAxis dataKey="day" {...axisX} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis {...axisY} />
                  <Tooltip {...tt} />
                  <Area type="monotone" dataKey="count" stroke="var(--gtm-chart-purple)" fillOpacity={1} fill="url(#gl)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            )}</Region>
          </Panel>

          <Panel title="Scores">
            <Region query={enrichmentQuery} label="Score distribution" isEmpty={e => e.score_distribution.length === 0} emptyHint="No scores" loadingHeight="h-40">{() => (
              <ResponsiveContainer width="100%" height={160}>
                <BarChart data={scoreDist}>
                  <CartesianGrid {...gridLines} />
                  <XAxis dataKey="range" {...axisX} />
                  <YAxis {...axisY} />
                  <Tooltip {...tt} />
                  <Bar dataKey="count" fill="var(--gtm-success)" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}</Region>
          </Panel>
        </div>

        {/* ── Row 4: Cities + Source Quality ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 gap-y-8">
          <Panel title="Top cities" badge={enrichment?.by_city ? `${enrichment.by_city.length}` : undefined}>
            <Region query={enrichmentQuery} label="Top cities" isEmpty={e => e.by_city.length === 0} emptyHint="No cities">{(enrichment) => (
              <div className="space-y-1.5 max-h-[200px] overflow-y-auto">
                {enrichment.by_city.slice(0, 12).map((c, i) => (
                  <div key={c.city} className="flex items-center gap-2 text-xs">
                    <span className="w-3 text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="w-24 truncate text-muted-foreground">{c.city || "Unknown city"}</span>
                    <div className="flex-1 h-1.5 bg-[var(--gtm-well)] rounded-full overflow-hidden">
                      <div className="h-full rounded-full bg-[var(--chart-1)]"
                        style={{ width: `${(c.count / (enrichment.by_city[0]?.count || 1)) * 100}%` }} />
                    </div>
                    <span className="w-7 text-right font-medium tabular-nums">{c.count}</span>
                    <Badge variant="secondary" className="text-xs px-1 py-0 w-10 justify-center tabular-nums">
                      {c.avg_score ?? "—"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}</Region>
          </Panel>

          <Panel title="Source quality" badge={sourceData.length ? `${sourceData.length}` : undefined}>
            <Region query={enrichmentQuery} label="Source quality" isEmpty={e => e.source_quality.length === 0} emptyHint="No sources">{() => (
              <div className="space-y-1.5 max-h-[200px] overflow-y-auto">
                {sourceData.map((s, i) => (
                  <div key={s.source} className="flex items-center gap-2 text-xs">
                    <span className="w-3 text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="w-28 truncate font-mono text-muted-foreground">{s.source}</span>
                    <div className="flex-1 h-1.5 bg-[var(--gtm-well)] rounded-full overflow-hidden">
                      <div className="h-full rounded-full bg-[var(--chart-1)]"
                        style={{ width: `${(s.count / (sourceData[0]?.count || 1)) * 100}%` }} />
                    </div>
                    <span className="w-7 text-right font-medium tabular-nums">{s.count}</span>
                    <Badge variant="secondary" className="text-xs px-1 py-0 w-10 justify-center tabular-nums">
                      {s.avg_score ?? "—"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}</Region>
          </Panel>
        </div>

        {/* ── Row 5: LLM Intelligence ── */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-x-10 gap-y-8">
          <Panel title="LLM tokens · 30d" className="lg:col-span-8"
            badge={llm?.total_tokens ? `${fmt(llm.total_tokens)} tokens · ${llm.total_calls} calls` : undefined}>
            <Region query={llmQuery} label="LLM token usage" isEmpty={l => l.by_day.length === 0} emptyHint="No calls" loadingHeight="h-40">{(llm) => (
              <ResponsiveContainer width="100%" height={140}>
                <AreaChart data={llm.by_day}>
                  <defs><linearGradient id="gt" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="var(--gtm-chart-teal)" stopOpacity={0.3} /><stop offset="95%" stopColor="var(--gtm-chart-teal)" stopOpacity={0} /></linearGradient></defs>
                  <CartesianGrid {...gridLines} />
                  <XAxis dataKey="day" {...axisX} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis {...axisY} tickFormatter={(v: number) => fmt(v)} />
                  <Tooltip {...tt} />
                  <Area type="monotone" dataKey="tokens" stroke="var(--gtm-chart-teal)" fillOpacity={1} fill="url(#gt)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            )}</Region>
          </Panel>

          <Panel title="LLM providers" className="lg:col-span-4">
            <Region query={llmQuery} label="LLM providers" isEmpty={l => l.by_provider.length === 0} emptyHint="No usage">{(llm) => (
              <div className="space-y-2">
                {llm.by_provider.map(p => (
                  <div key={p.provider} className="flex items-center gap-2 text-xs">
                    <span className="flex-1 font-mono truncate text-muted-foreground">{p.provider}</span>
                    <span className="font-medium tabular-nums">{fmt(p.tokens || 0)}</span>
                    <Badge variant="secondary" className="text-xs px-1 py-0 tabular-nums">{p.calls}c</Badge>
                  </div>
                ))}
              </div>
            )}</Region>
          </Panel>
        </div>

        {/* ── Row 6: Collection Jobs Trend ── */}
          <Panel title="Jobs vs. leads · 30d" badge={collection?.jobs_by_day?.length ? `avg ${avgLeadsPerJob.toFixed(1)} leads/job` : undefined}>
            <Region query={collectionQuery} label="Jobs and leads" isEmpty={c => c.jobs_by_day.length === 0} emptyHint="No jobs">{(collection) => (
              <ResponsiveContainer width="100%" height={140}>
              <BarChart data={collection.jobs_by_day}>
                <CartesianGrid {...gridLines} />
                <XAxis dataKey="day" {...axisX} tickFormatter={(v: string) => v.slice(5)} />
                <YAxis {...axisY} />
                <Tooltip {...tt} />
                <Bar dataKey="jobs" fill="var(--gtm-chart-purple)" radius={[3, 3, 0, 0]} />
                <Bar dataKey="leads" fill="var(--gtm-success)" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            )}</Region>
          </Panel>
        </>}
      </PageContent>
    </div>
  )
}

// Calm, contrast-checked fills: teal (3:1+ on white and on the dark sheet) and the muted text tone at 70%.
const FILLED = "var(--gtm-chart-teal)"
const NO_DATA = "color-mix(in oklab, var(--muted-foreground) 70%, transparent)"

const usd = (n: number) => (n > 0 && n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`)

/** Shared records and workbook activity: the current data model. Reads only the overview response. */
function CurrentModelView({ overview }: { overview: AnalyticsOverview }) {
  const rec = overview.records!, act = overview.activity, spend = overview.spend, providers = overview.providers ?? []
  const ran = (act?.cells_filled ?? 0) + (act?.cells_no_data ?? 0)
  const days = act?.by_day.map(d => ({ day: d.date, filled: d.filled, no_data: d.no_data })) ?? []
  const emptyWorkspace = rec.companies === 0 && rec.people === 0 && act?.workbooks === 0
    && act.workbooks_run === 0 && act.running_workbooks === 0 && act.failed_workbooks === 0
    && ran === 0 && !days.some(day => day.filled || day.no_data)
    && spend?.window_usd === 0 && spend.total_usd === 0 && overview.providers?.length === 0
  if (emptyWorkspace) return <div className="overview-notice flex items-center justify-between gap-3">
    <span>No activity yet</span>
    <Link to="/companies" className="workbench-text-action">Add companies</Link>
  </div>
  return (
    <>
      <Stats items={[
        { label: "Companies", value: fmt(rec.companies) },
        { label: "People", value: fmt(rec.people) },
        { label: "Verified emails", value: fmt(rec.verified_emails) },
        { label: "Cells filled", value: act ? fmt(act.cells_filled) : "—", note: !act ? "Unavailable" : undefined },
        { label: "Provider spend", value: spend ? usd(spend.window_usd) : "—", note: !spend ? "Unavailable" : undefined },
      ]} />
      {act && ran === 0 && overview.providers && !providers.length ? (
        <div className="overview-notice flex items-center justify-between gap-3">
          <span>No runs in {act.window_days} days</span>
          <Link to="/workbooks" className="workbench-text-action">Open workbooks</Link>
        </div>
      ) : <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-x-12 gap-y-8">
        <Panel title={`Daily fills · ${act?.window_days ?? 30}d`}>
          {!act ? <Empty hint="Activity unavailable" /> : ran === 0 ? <Empty hint="No cells written" /> : (
            <div className="space-y-3">
              <Legend items={[{ label: "Filled", color: FILLED }, { label: "No data", color: NO_DATA }]} />
              {/* The data tables below carry these numbers for screen readers. */}
              <div aria-hidden="true">
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={days} barCategoryGap="30%" accessibilityLayer={false}>
                    <CartesianGrid {...gridLines} />
                    <XAxis dataKey="day" {...axisX} tickFormatter={(v: string) => v.slice(5)} />
                    <YAxis allowDecimals={false} width={32} {...axisY} />
                    <Tooltip {...tt} />
                    <Bar dataKey="filled" name="Filled" stackId="a" fill={FILLED} maxBarSize={40} />
                    <Bar dataKey="no_data" name="No data" stackId="a" fill={NO_DATA} maxBarSize={40} radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </Panel>
        <Panel title="Providers">
          {!overview.providers ? <Empty hint="Activity unavailable" /> : providers.length === 0 ? <Empty hint="No activity" /> : (
            <div className="space-y-2">
              {providers.map(p => (
                <div key={p.provider} className="flex items-center gap-3 text-[13px]">
                  <span className="flex-1 truncate">{p.provider}</span>
                  <span className="tabular-nums">{p.cells_filled} filled</span>
                  <span className="w-12 text-right text-muted-foreground tabular-nums">{p.share_pct}%</span>
                  <span className="w-14 text-right tabular-nums">{usd(p.spend_usd)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>}
      <Stats items={[
        { label: "Missing domains", value: fmt(rec.companies_needing_domain) },
        { label: "Email coverage", value: `${rec.email_pct}%`, note: `${rec.verified_pct}% verified` },
        ...(act ? [{ label: "Fill rate", value: `${act.fill_rate_pct}%`, note: `${act.workbooks_run}/${act.workbooks} workbooks run` }] : []),
        ...(spend ? [{ label: "All-time spend", value: usd(spend.total_usd) }] : []),
      ]} />
      <details className="analytics-data-tables"><summary>Data tables</summary><div>
        <AnalyticsTable title="Cells written by day" columns={["Day", "Filled", "No data"]} rows={days.map(d => [d.day, d.filled, d.no_data])} query={{ data: act, isError: !act }} />
        <AnalyticsTable title="Providers" columns={["Provider", "Cells filled", "Share of filled", "Paid attempts", "Spend (USD)"]} rows={providers.map(p => [p.provider, p.cells_filled, `${p.share_pct}%`, p.paid_attempts, p.spend_usd.toFixed(2)])} query={{ data: overview.providers, isError: !overview.providers }} />
      </div></details>
    </>
  )
}

function Empty({ hint }: { hint: string }) {
  return (
    <div className="h-20 flex flex-col items-center justify-center gap-1 text-center">
      <Database className="size-4 text-muted-foreground/20" aria-hidden="true" />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}

/** One analytics data region: loading, error (with Retry), empty, or loaded. */
function Region<T>({ query, label, isEmpty, emptyHint, loadingHeight = "h-20", children }: {
  query: UseQueryResult<T>
  label: string
  isEmpty?: (data: T) => boolean
  emptyHint: string
  loadingHeight?: string
  children: (data: T) => ReactNode
}) {
  const state = analyticsRegionState(query, isEmpty)
  if (state.kind === "loading") return (
    <div role="status" aria-label={`Loading ${label}`}>
      <Skeleton className={`${loadingHeight} rounded-lg`} />
      <span className="sr-only">Loading {label}…</span>
    </div>
  )
  if (state.kind === "error") return (
    <ErrorState title={`${label} is unavailable`} error={query.error} retry={() => void query.refetch()} />
  )
  if (state.kind === "empty") return <Empty hint={emptyHint} />
  return <>{children(query.data as T)}</>
}

function AnalyticsTable({title,columns,rows,query}:{title:string;columns:string[];rows:(string|number)[][];query:{data:unknown;isError:boolean}}) { return <section><h2>{title}</h2>{rows.length?<table><caption className="sr-only">{title}</caption><thead><tr>{columns.map(column=><th scope="col" key={column}>{column}</th>)}</tr></thead><tbody>{rows.map((row,index)=><tr key={index}>{row.map((value,column)=><td key={column}>{value}</td>)}</tr>)}</tbody></table>:<p>{query.data===undefined?(query.isError?"Could not load data.":"Loading…"):"No data"}</p>}</section> }
