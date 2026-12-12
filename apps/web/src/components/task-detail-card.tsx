import React, { useState, useEffect, useRef } from "react"
import { useConfirm } from "@/components/dialog-provider"
import { Link, useNavigate } from "react-router-dom"
import {
  CheckCircle2, XCircle, Clock, Loader2, ChevronDown,
  Brain, ExternalLink, MapPin, Globe, Link2, Briefcase, Star,
  FileSearch, Users, Shield, Layers, Sparkles, Zap,
  StopCircle, Trash2, RefreshCw, FileX2, Mail, Database,
  TrendingUp, ShieldCheck, Activity,
  AlertTriangle,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { TierIcon } from "@/components/semantic-icons"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { ScrollArea } from "@/components/ui/scroll-area"
import { openEventStream } from "@/lib/events"
import { cn } from "@/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { queryKeys } from "@/lib/query-client"
import { taskCreatedAt, taskDuration } from "@/lib/task-time"
import { useRole } from "@/lib/automation-hooks"
import { useTaskAction } from "@/lib/task-actions"
import { ErrorState } from "@/components/states"
import { toast } from "@/lib/notify"

// ── Types ────────────────────────────────────────────────────────

interface JobStage {
  id: number
  job_id: string
  stage: string
  status: string
  input_count: number
  output_count: number
  rejected_count: number
  details: Record<string, unknown>
  started_at: string
  completed_at: string
}

interface JobDetail {
  id: string
  query: string
  intent: string
  intent_details: Record<string, unknown>
  status: string
  leads_found: number
  created_at: string
  started_at: string
  completed_at: string
  error: string
  stages: JobStage[]
}

interface JobLead {
  id: number
  company: string
  email: string
  phone: string
  website: string
  score: number
  score_tier: string
  source: string
  source_url: string
  city: string
}

// ── Constants ────────────────────────────────────────────────────

const STATUS_ICON: Record<string, typeof CheckCircle2> = {
  done: CheckCircle2,
  running: Loader2,
  pending: Clock,
  failed: XCircle,
  cancelled: StopCircle,
}

const STATUS_COLORS: Record<string, string> = {
  done: "text-green-500",
  running: "text-blue-500",
  pending: "text-muted-foreground",
  failed: "text-destructive",
  cancelled: "text-orange-500",
}

const STAGE_META: Record<string, { icon: typeof Globe; label: string; color: string }> = {
  maps:             { icon: MapPin,     label: "Maps",              color: "text-red-500" },
  web:              { icon: Globe,      label: "Web",               color: "text-blue-500" },
  directories:      { icon: FileSearch, label: "Directories",       color: "text-amber-500" },
  linkedin:         { icon: Link2,      label: "LinkedIn",          color: "text-sky-600" },
  job_boards:       { icon: Briefcase,  label: "Job Boards",        color: "text-emerald-500" },
  review_sites:     { icon: Star,       label: "Reviews",           color: "text-yellow-500" },
  registry_sources: { icon: Database,   label: "Registries",        color: "text-lime-600" },
  validate:         { icon: Shield,     label: "Validate",          color: "text-violet-500" },
  post_validate:    { icon: ShieldCheck, label: "Contact quality",  color: "text-violet-600" },
  dedup:            { icon: Layers,     label: "Dedup",             color: "text-orange-500" },
  score:            { icon: Brain,      label: "Scoring",           color: "text-purple-500" },
  enrich:           { icon: Sparkles,   label: "Enrich",            color: "text-cyan-500" },
  decision_makers:  { icon: Users,      label: "People",            color: "text-pink-500" },
  personal_emails:  { icon: Mail,       label: "Emails",            color: "text-teal-500" },
  email_waterfall:  { icon: Mail,       label: "Email waterfall",  color: "text-teal-600" },
  crosslinked:      { icon: Link2,      label: "LinkedIn PPL",      color: "text-blue-600" },
  hiring_signals:   { icon: TrendingUp, label: "Hiring",            color: "text-green-500" },
  smtp_verify:      { icon: ShieldCheck, label: "SMTP",             color: "text-indigo-500" },
  deliverability:   { icon: ShieldCheck, label: "Deliverability",   color: "text-indigo-600" },
  quality_gate:     { icon: Shield,      label: "Quality gate",     color: "text-green-600" },
  store:            { icon: Database,   label: "Store",             color: "text-slate-500" },
}

// ── Stage Component (Compact) ────────────────────────────────────

function StageRow({ stage }: { stage: JobStage }) {
  const meta = STAGE_META[stage.stage] || { icon: Zap, label: stage.stage, color: "text-muted-foreground" }
  const StageIcon = meta.icon
  const StatusIcon = STATUS_ICON[stage.status] || Clock
  const isRunning = stage.status === "running"

  const details = stage.details || {}
  const tiers = details.tiers as Record<string, number> | undefined
  const reasons = details.reasons as Record<string, number> | undefined
  const samples = details.samples as string[] | undefined
  const tokens = details.tokens as Record<string, unknown> | undefined
  const error = details.error as string | undefined
  const crossRemoved = details.cross_job_removed as number | undefined
  const rejectedNames = details.rejected_names as string[] | undefined
  const aiApplied = details.ai_applied as number | undefined
  const aiUsed = details.ai as boolean | undefined
  const errors = details.errors as string[] | undefined

  const hasDetails = !!(tiers || reasons || samples || tokens || error || crossRemoved || rejectedNames || aiApplied !== undefined || errors?.length)

  return (
    <Collapsible>
      <CollapsibleTrigger className="w-full" disabled={!hasDetails}>
        <div className="flex items-center gap-2 py-1.5 px-2 rounded-md hover:bg-muted/50 transition-colors text-left group">
          <div className={cn("size-5 rounded flex items-center justify-center bg-muted/80 shrink-0", meta.color)}>
            <StageIcon className="size-3" />
          </div>
          <span className="text-xs font-medium flex-1 truncate">{meta.label}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {stage.output_count > 0 && <span className="text-foreground font-medium">{stage.output_count}</span>}
            {stage.rejected_count > 0 && <span className="text-destructive/70 ml-1">-{stage.rejected_count}</span>}
          </span>
          <StatusIcon className={cn("size-3 shrink-0", STATUS_COLORS[stage.status], isRunning && "animate-spin")} />
          {hasDetails && <ChevronDown className="size-2.5 text-muted-foreground opacity-0 group-hover:opacity-100" />}
        </div>
      </CollapsibleTrigger>

      {hasDetails && (
        <CollapsibleContent>
          <div className="ml-7 mr-2 mb-1.5 p-2 rounded bg-muted/30 space-y-1 text-xs">
            {tiers && (
              <div className="flex flex-wrap gap-1">
                {Object.entries(tiers).map(([t, count]) => (
                  <Badge key={t} variant="outline" className="capitalize">
                    <TierIcon tier={t} className="size-3" />{t}: {count}
                  </Badge>
                ))}
              </div>
            )}
            {crossRemoved !== undefined && crossRemoved > 0 && (
              <div className="text-muted-foreground">{crossRemoved} cross-job dupes removed</div>
            )}
            {reasons && (
              <div className="text-muted-foreground">
                {Object.entries(reasons).slice(0, 4).map(([r, c]) => `${r.replace(/_/g, " ")}: ${c}`).join(" · ")}
              </div>
            )}
            {rejectedNames && rejectedNames.length > 0 && (
              <div className="flex flex-wrap gap-0.5">
                {rejectedNames.slice(0, 8).map((name, i) => (
                  <Badge key={i} variant="outline" className="text-xs px-1 py-0 border-destructive/20 text-destructive/70">{name}</Badge>
                ))}
                {rejectedNames.length > 8 && <span className="text-muted-foreground">+{rejectedNames.length - 8}</span>}
              </div>
            )}
            {tokens && (
              <div className="text-muted-foreground">
                {(tokens.total_tokens as number) ?? 0} tokens · {(tokens.calls as number) ?? 0} calls
              </div>
            )}
            {aiApplied !== undefined && (
              <div className={aiUsed ? "text-muted-foreground" : "text-amber-600"}>
                {aiUsed ? `AI scores applied to ${aiApplied} candidates` : "AI unavailable · heuristic scoring used"}
              </div>
            )}
            {errors && errors.length > 0 && (
              <div className="text-amber-600 truncate" title={errors.join(" · ")}>
                {errors[errors.length - 1]}
              </div>
            )}
            {samples && samples.length > 0 && (
              <div className="text-muted-foreground truncate">
                {samples.slice(0, 4).join(", ")}{samples.length > 4 && ` +${samples.length - 4}`}
              </div>
            )}
            {error && <div className="text-destructive">{error}</div>}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

// ── Compact Card (for chat + list cards) ─────────────────────────

function CompactStageProgress({ stages }: { stages: JobStage[] }) {
  const total = stages.length || 1
  const completed = stages.filter(s => s.status === "done").length
  const failed = stages.filter(s => s.status === "failed").length
  const pct = Math.round(((completed + failed) / total) * 100)

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{completed}/{total} stages</span>
        <span>{pct}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
        <div
          className={cn(
            "h-full rounded-full transition-all duration-500",
            failed > 0 ? "bg-destructive" : "bg-primary"
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

// ── Live Activity Feed ───────────────────────────────────────────

interface ActivityEvent { ts: number; stage: string; message: string }

function LiveActivityFeed({ events, isRunning }: { events: ActivityEvent[]; isRunning: boolean }) {
  const endRef = useRef<HTMLDivElement>(null)
  // Auto-scroll to the newest line as events stream in.
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }) }, [events.length])
  if (!events.length) return null
  return (
    <div>
      <h3 className="text-xs font-medium mb-1.5 flex items-center gap-1.5 text-muted-foreground">
        {isRunning ? (
          <span className="relative flex size-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-500 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-green-500" />
          </span>
        ) : <Activity className="size-3" />}
        Live Activity
        <span className="text-muted-foreground/60 tabular-nums">({events.length})</span>
      </h3>
      <ScrollArea className="h-44 rounded-md border bg-muted/20">
        <div className="p-2 space-y-0.5 font-mono text-xs leading-relaxed">
          {events.map((e, i) => {
            const meta = STAGE_META[e.stage]
            return (
              <div key={`${e.ts}-${i}`} className="flex items-start gap-2">
                <span className="text-muted-foreground/50 tabular-nums shrink-0">
                  {new Date(e.ts * 1000).toLocaleTimeString([], { hour12: false })}
                </span>
                {meta && <span className={cn("shrink-0 font-medium", meta.color)}>{meta.label}</span>}
                <span className="text-foreground/90 break-words min-w-0">{e.message}</span>
              </div>
            )
          })}
          <div ref={endRef} />
        </div>
      </ScrollArea>
    </div>
  )
}

// ── Main Export ──────────────────────────────────────────────────

export interface TaskDetailCardProps {
  jobId: string
  compact?: boolean
}

export function TaskDetailCard({ jobId, compact = false }: TaskDetailCardProps) {
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  const [, setTick] = useState(0)
  const { canEdit } = useRole()
  const action = useTaskAction(jobId)
  const path = "/api/jobs/" + encodeURIComponent(jobId)
  const detail = useQuery({
    queryKey: queryKeys.jobs.detail(jobId),
    queryFn: async ({ signal }) => {
      const res = await fetch(path, { signal })
      if (res.status === 404) return null
      if (!res.ok) throw new Error("Could not load task details")
      const job: JobDetail = await res.json()
      if (job?.id !== jobId || !job.status) throw new Error("Invalid task response")
      return job
    },
    refetchInterval: query => ["running", "pending"].includes(query.state.data?.status ?? "") ? 2000 : false,
    retry: false,
  })
  const job = detail.data
  // Keep task controls usable if the separate lead list is slow or unavailable.
  const leadList = useQuery({
    queryKey: [...queryKeys.jobs.detail(jobId), "leads", job?.status],
    enabled: !!job && !compact,
    queryFn: async ({ signal }): Promise<JobLead[]> => {
      const response = await fetch(path + "/leads", { signal })
      if (!response.ok) throw new Error("Could not load this task’s leads")
      const result = await response.json()
      const rows = Array.isArray(result) ? result : result?.leads
      if (!Array.isArray(rows)) throw new Error("Invalid task leads response")
      return rows
    },
    refetchInterval: job?.status === "running" ? 2000 : false,
    retry: false,
  })
  const leads = leadList.data ?? []

  // Backfill the activity feed with events that already happened for this job.
  useEffect(() => {
    let cancelled = false
    setActivity([])
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/events`)
      .then(r => (r.ok ? r.json() : { events: [] }))
      .then(d => {
        if (cancelled) return
        const evs: ActivityEvent[] = (d.events || []).map((e: Record<string, unknown>) => ({
          ts: Number(e.ts) || 0, stage: String(e.stage || ""), message: String(e.message || ""),
        }))
        setActivity(evs)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [jobId])

  // Tick once a second while running so the elapsed timer counts up live.
  useEffect(() => {
    if (!job || job.status !== "running") return
    const id = setInterval(() => setTick(t => t + 1), 1000)
    return () => clearInterval(id)
  }, [job?.status])

  // Real-time SSE updates for running jobs
  useEffect(() => {
    if (!job || job.status !== "running") return
    // No reconnect: the stream closes on error, as before (lib/events fetches a fresh ticket per open).
    return openEventStream({
      onMessage: (e) => {
        try {
          const data = JSON.parse(e.data)
          if (data.type === "heartbeat") return
          const payload = data.payload || data
          if (payload.job_id === jobId) {
            // Stream the human-readable message into the live activity feed.
            if (payload.message) {
              setActivity(prev => {
                const last = prev[prev.length - 1]
                if (last && last.ts === (payload.ts || 0) && last.message === payload.message) return prev
                return [...prev, {
                  ts: payload.ts || Date.now() / 1000,
                  stage: payload.stage || "",
                  message: payload.message,
                }].slice(-300)
              })
            }
            void detail.refetch({ cancelRefetch: false })
          }
        } catch { /* ignore */ }
      },
    })
  }, [job?.status, jobId])

  if (detail.isError && !job) return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
  if (detail.isPending) {
    return compact ? (
      <Skeleton className="h-24 w-full rounded-lg" />
    ) : (
      <div className="space-y-3 p-3">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-4 w-48" />
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
      </div>
    )
  }

  if (!job) {
    return (
      <div className="text-sm text-muted-foreground p-3 text-center">
        Task not found
      </div>
    )
  }

  const StatusIcon = STATUS_ICON[job.status] || Clock
  const isRunning = job.status === "running"

  const duration = taskDuration(job)

  const formatDuration = (s: number) => {
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    return `${m}m ${s % 60}s`
  }

  // ── Compact mode (chat / list cards) ───────────────────────────
  if (compact) {
    const handleOpenInWorkbook = async (e: React.MouseEvent) => {
      e.stopPropagation()
      try {
        const { createWorkbookFromJobs } = await import("@/lib/workbook-api")
        const wb = await createWorkbookFromJobs({ job_ids: [job.id] })
        toast.success(`Workbook "${wb.name}" created with ${wb.total_rows} leads`)
        navigate(`/workbooks/${wb.id}`)
      } catch (err) {
        toast.error("Failed to create workbook")
      }
    }

    return (
      <Card
        className="cursor-pointer hover:bg-accent/50 transition-colors"
        onClick={() => navigate(`/agents/${job.id}`)}
      >
        <CardContent className="p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <Link to={`/agents/${job.id}`} className="block text-sm font-medium truncate" onClick={e => e.stopPropagation()}>{job.query}</Link>
              <div className="flex items-center gap-2 mt-0.5">
                <StatusIcon className={cn("size-3.5", STATUS_COLORS[job.status], isRunning && "animate-spin")} />
                <span className="text-xs text-muted-foreground capitalize">{job.status}</span>
                {job.leads_found > 0 && (
                  <Badge variant="outline" className="text-xs py-0">{job.leads_found} qualified</Badge>
                )}
                {duration > 0 && (
                  <span className="text-xs text-muted-foreground">{formatDuration(duration)}</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0 mt-1">
              {canEdit && job.status === "done" && job.leads_found > 0 && (
                <Button type="button" variant="ghost" size="icon-xs" onClick={handleOpenInWorkbook}
                  aria-label="Open in workbook" title="Open in workbook">
                  <Database aria-hidden="true" />
                </Button>
              )}
              <ExternalLink className="size-3.5 text-muted-foreground" />
            </div>
          </div>
          {job.stages?.length > 0 && <CompactStageProgress stages={job.stages} />}
        </CardContent>
      </Card>
    )
  }

  // ── Full mode (detail page) — compact single-screen layout ────

  const sourceStages = (job.stages || []).filter(s =>
    ["maps", "web", "directories", "linkedin", "job_boards", "review_sites", "registry_sources"].includes(s.stage)
  )
  const totalDiscovered = sourceStages.reduce((sum, s) => sum + s.output_count, 0)
  const validateStage = job.stages?.find(s => s.stage === "validate")
  const dedupStage = job.stages?.find(s => s.stage === "dedup")
  const scoreStage = job.stages?.find(s => s.stage === "score")
  const postValidateStage = job.stages?.find(s => s.stage === "post_validate")
  const qualityStage = job.stages?.find(s => s.stage === "quality_gate")
  const storeStage = job.stages?.find(s => s.stage === "store")
  const qualifiedLeads = leads.filter(lead => lead.score_tier !== "unqualified")
  const unqualifiedLeads = leads.length - qualifiedLeads.length
  const qualifiedCount = qualityStage?.output_count ?? (leadList.data ? qualifiedLeads.length : job.leads_found)
  const legacyQualityMismatch = job.status === "done" && leads.length > 0 && qualifiedCount === 0

  const totalStages = (job.stages || []).length || 1
  const completedStages = (job.stages || []).filter(s => s.status === "done").length
  const pipelinePct = Math.round((completedStages / totalStages) * 100)

  return (
    <div className="space-y-3">
      {detail.isError && <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />}
      <div className="flex flex-wrap items-start gap-3">
        <StatusIcon className={cn("size-5 mt-0.5 shrink-0", STATUS_COLORS[job.status], isRunning && "animate-spin")} />
        <div className="flex-1 min-w-0">
          <h1 className="text-base font-semibold leading-tight [overflow-wrap:anywhere]">{job.query}</h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge variant={job.status === "done" ? "default" : job.status === "failed" ? "destructive" : "secondary"} className="text-xs">
              {job.status}
            </Badge>
            <Badge variant="outline" className="text-xs capitalize">
              {(job.intent || "market_search").replace(/_/g, " ")}
            </Badge>
            {job.leads_found > 0 && (
              <span className="text-xs text-muted-foreground">{job.leads_found} qualified</span>
            )}
            {duration > 0 && (
              <span className="text-xs text-muted-foreground">{formatDuration(duration)}</span>
            )}
            <span className="text-xs text-muted-foreground">
              {taskCreatedAt(job.created_at)?.toLocaleString() ?? "Time unavailable"}
            </span>
          </div>
        </div>
        {/* Actions */}
        {canEdit && <fieldset disabled={action.isPending} className="flex flex-wrap items-center gap-1 shrink-0 max-sm:w-full">
          {(job.status === "running" || job.status === "pending") && (
            <Button variant="outline" size="sm" className="h-6 text-xs gap-0.5 px-2 text-destructive hover:text-destructive" onClick={async () => {
              await action.mutateAsync("cancel")
            }}>
              <StopCircle className="size-3" /> Stop
            </Button>
          )}
          {(job.status === "failed" || job.status === "cancelled") && (
            <Button variant="outline" size="sm" className="h-6 text-xs gap-0.5 px-2" onClick={async () => {
              await action.mutateAsync("retry")
            }}>
              <RefreshCw className="size-3" /> Retry
            </Button>
          )}
          {job.status === "done" && qualifiedCount > 0 && (
            <Button variant="outline" size="sm" className="h-6 text-xs gap-0.5 px-2" onClick={async () => {
              try {
                const { createWorkbookFromJobs } = await import("@/lib/workbook-api")
                const wb = await createWorkbookFromJobs({ job_ids: [job.id] })
                toast.success(`Workbook "${wb.name}" created`)
                navigate(`/workbooks/${wb.id}`)
              } catch {
                toast.error("Failed to create workbook")
              }
            }}>
              <Database className="size-3" /> Workbook
            </Button>
          )}
          <Button aria-label="Remove task and keep leads" variant="ghost" size="sm" className="h-6 text-xs gap-0.5 px-1.5" onClick={async () => {
            if (await action.mutateAsync("remove")) navigate("/agents")
          }}>
            <FileX2 className="size-3" />
          </Button>
          <Button aria-label="Delete task and leads" variant="ghost" size="sm" className="h-6 text-xs gap-0.5 px-1.5 text-destructive hover:text-destructive" onClick={async () => {
            if (!await confirm({ title: `Delete task “${job.query}”?`, description: "Its leads are deleted too. This cannot be undone.", confirmLabel: "Delete task and leads", destructive: true })) return
            if (await action.mutateAsync("delete")) navigate("/agents")
          }}>
            <Trash2 className="size-3" />
          </Button>
        </fieldset>}
      </div>

      {/* ── Metrics: inline row ── */}
      <div className="flex items-center gap-2 flex-wrap">
        <MetricPill icon={Globe} label="Discovered" value={totalDiscovered} />
        <MetricPill icon={Shield} label="Name pass" value={validateStage?.output_count ?? 0} sub={validateStage?.rejected_count ? `-${validateStage.rejected_count}` : undefined} />
        <MetricPill icon={Layers} label="Unique" value={dedupStage?.output_count ?? 0} />
        <MetricPill icon={ShieldCheck} label="Contactable" value={postValidateStage?.output_count ?? 0} />
        <MetricPill icon={Brain} label="Scored" value={scoreStage?.output_count ?? 0} />
        <MetricPill icon={Shield} label="Qualified" value={qualifiedCount} sub={qualityStage?.rejected_count ? `-${qualityStage.rejected_count}` : unqualifiedLeads ? `-${unqualifiedLeads}` : undefined} />
        {storeStage && <MetricPill icon={Database} label="Stored" value={storeStage.output_count} />}
        {/* Pipeline progress */}
        <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="tabular-nums">{completedStages}/{totalStages}</span>
          <div className="w-16 h-1.5 rounded-full bg-muted overflow-hidden">
            <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${pipelinePct}%` }} />
          </div>
          <span className="tabular-nums">{pipelinePct}%</span>
        </div>
      </div>

      <Separator />

      {legacyQualityMismatch && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-medium">No actionable leads in this task</div>
            <div className="mt-0.5 opacity-80">
              {leads.length} legacy candidates were stored, but all are unqualified. Treat them as rejected source documents, not outreach-ready companies.
            </div>
          </div>
        </div>
      )}

      {/* ── Live Activity: streamed per-stage messages ── */}
      {activity.length > 0 && (
        <>
          <LiveActivityFeed events={activity} isRunning={isRunning} />
          <Separator />
        </>
      )}

      {/* ── Pipeline Stages: 2-column grid ── */}
      <div>
        <h3 className="text-xs font-medium mb-1.5 flex items-center gap-1.5 text-muted-foreground">
          <Zap className="size-3" />
          Pipeline ({(job.stages || []).length} stages)
        </h3>
        <div className="grid grid-cols-2 gap-x-2 gap-y-0">
          {(job.stages || []).map(stage => (
            <StageRow key={stage.id} stage={stage} />
          ))}
        </div>
        {(!job.stages || job.stages.length === 0) && (
          <div className="text-xs text-muted-foreground py-3 text-center">No stages recorded</div>
        )}
      </div>

      {job.error && (
        <>
          <Separator />
          <div className="text-xs text-destructive">
            <strong>Error:</strong> {job.error}
          </div>
        </>
      )}

      {/* ── Leads Table: compact ── */}
      {leadList.isError && <div role="alert" className="text-sm">Task leads are unavailable. <Button variant="outline" size="sm" disabled={leadList.isFetching} onClick={() => void leadList.refetch()}>Retry leads</Button></div>}
      {leads.length > 0 && (
        <>
          <Separator />
          <div>
            <h3 className="text-xs font-medium mb-1.5 flex items-center gap-1.5 text-muted-foreground">
              <Users className="size-3" />
              {unqualifiedLeads > 0 ? "Stored candidates" : "Qualified leads"} ({leads.length})
            </h3>
            <div className="rounded-md border overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left px-2 py-1.5 font-medium text-muted-foreground">Company</th>
                    <th className="text-left px-2 py-1.5 font-medium text-muted-foreground">Email</th>
                    <th className="text-left px-2 py-1.5 font-medium text-muted-foreground">City</th>
                    <th className="text-left px-2 py-1.5 font-medium text-muted-foreground">Score</th>
                    <th className="text-left px-2 py-1.5 font-medium text-muted-foreground">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.slice(0, 20).map(lead => (
                    <tr
                      key={lead.id}
                      className="border-t border-border/30 hover:bg-muted/30 cursor-pointer transition-colors"
                      onClick={event => { if (!(event.target as Element).closest("a")) navigate(`/leads/${lead.id}`) }}
                    >
                      <td className="px-2 py-1 font-medium truncate max-w-[160px]"><Link className="hover:underline focus-visible:underline" to={`/leads/${lead.id}`}>{lead.company || "View lead"}</Link></td>
                      <td className="px-2 py-1 text-muted-foreground truncate max-w-[180px]">{lead.email || "—"}</td>
                      <td className="px-2 py-1 text-muted-foreground">{lead.city || "—"}</td>
                      <td className="px-2 py-1">
                        {lead.score_tier && (
                          <Badge variant="outline" aria-label={`${lead.score_tier} tier, score ${lead.score}`}>
                            <TierIcon tier={lead.score_tier} className="size-3" />{lead.score}
                          </Badge>
                        )}
                      </td>
                      <td className="px-2 py-1 text-muted-foreground">{lead.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {leads.length > 20 && (
                <div className="text-center py-1.5 text-xs text-muted-foreground border-t">
                  +{leads.length - 20} more leads
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// ── Metric Pill (inline) ─────────────────────────────────────────

function MetricPill({ label, value, icon: Icon, sub }: {
  label: string; value: number; icon: typeof Globe; sub?: string
}) {
  return (
    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border bg-card text-xs">
      <Icon className="size-3 text-muted-foreground" />
      <span className="text-muted-foreground">{label}</span>
      <span className="font-semibold tabular-nums">{value}</span>
      {sub && <span className="text-destructive/70 text-xs">{sub}</span>}
    </div>
  )
}

export default TaskDetailCard
