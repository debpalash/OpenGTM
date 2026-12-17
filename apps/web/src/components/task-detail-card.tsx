import React, { useState, useEffect, useRef } from "react"
import { useConfirm } from "@/components/dialog-provider"
import { Link, useNavigate } from "react-router-dom"
import {
  CheckCircle2, XCircle, Clock, Loader2, ChevronDown,
  Brain, MapPin, Globe, Link2, Briefcase, Star,
  FileSearch, Users, Shield, Layers, Sparkles, Zap,
  StopCircle, Trash2, RefreshCw, FileX2, Mail, Database,
  TrendingUp, ShieldCheck, MoreHorizontal,
  AlertTriangle,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { TierIcon } from "@/components/semantic-icons"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { PageContent, PageHeader, SectionHeading, Stats, StatusBadge } from "@/design-system/patterns/workbench"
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

const STAGE_META: Record<string, { icon: typeof Globe; label: string }> = {
  maps:             { icon: MapPin,     label: "Maps" },
  web:              { icon: Globe,      label: "Web" },
  directories:      { icon: FileSearch, label: "Directories" },
  linkedin:         { icon: Link2,      label: "LinkedIn" },
  job_boards:       { icon: Briefcase,  label: "Job Boards" },
  review_sites:     { icon: Star,       label: "Reviews" },
  registry_sources: { icon: Database,   label: "Registries" },
  validate:         { icon: Shield,     label: "Validate" },
  post_validate:    { icon: ShieldCheck, label: "Contact quality" },
  dedup:            { icon: Layers,     label: "Dedup" },
  score:            { icon: Brain,      label: "Scoring" },
  enrich:           { icon: Sparkles,   label: "Enrich" },
  decision_makers:  { icon: Users,      label: "People" },
  personal_emails:  { icon: Mail,       label: "Emails" },
  email_waterfall:  { icon: Mail,       label: "Email waterfall" },
  crosslinked:      { icon: Link2,      label: "LinkedIn PPL" },
  hiring_signals:   { icon: TrendingUp, label: "Hiring" },
  smtp_verify:      { icon: ShieldCheck, label: "SMTP" },
  deliverability:   { icon: ShieldCheck, label: "Deliverability" },
  quality_gate:     { icon: Shield,      label: "Quality gate" },
  store:            { icon: Database,   label: "Store" },
}

// ── Stage Component (Compact) ────────────────────────────────────

function StageRow({ stage }: { stage: JobStage }) {
  const meta = STAGE_META[stage.stage] || { icon: Zap, label: stage.stage }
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
        <div className="flex min-h-9 items-center gap-2.5 px-3 -mx-3 rounded-lg hover:bg-[var(--gtm-hover)] transition-colors text-left group">
          <StageIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm flex-1 truncate">{meta.label}</span>
          <span className="w-10 text-right text-[13px] tabular-nums">{stage.output_count > 0 && stage.output_count}</span>
          <span className="w-8 text-[13px] text-muted-foreground tabular-nums">{stage.rejected_count > 0 && `-${stage.rejected_count}`}</span>
          {stage.status !== "done"
            ? <StatusIcon className={cn("size-3.5 shrink-0", STATUS_COLORS[stage.status], isRunning && "animate-spin")} aria-label={stage.status} />
            : <span className="size-3.5 shrink-0" />}
          {hasDetails && <ChevronDown className="size-3 text-muted-foreground opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100" aria-hidden="true" />}
        </div>
      </CollapsibleTrigger>

      {hasDetails && (
        <CollapsibleContent>
          <div className="ml-6 mb-2 space-y-1 text-[13px]">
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
      <div className="h-1 rounded-full bg-[var(--gtm-well)] overflow-hidden">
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
    <section aria-label="Activity" className="space-y-3">
      <SectionHeading title="Activity" action={isRunning ? <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><span className="size-1.5 rounded-full bg-green-500 animate-pulse" aria-hidden="true" />Live</span> : undefined} />
      <div role="log" aria-live="off" tabIndex={0} aria-label="Task activity log" className="max-h-60 overflow-y-auto text-[13px] leading-6">
        {events.map((e, i) => {
          const meta = STAGE_META[e.stage]
          return (
            <div key={`${e.ts}-${i}`} className="flex items-baseline gap-3">
              <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {new Date(e.ts * 1000).toLocaleTimeString([], { hour12: false })}
              </span>
              <span className="min-w-0 break-words">
                {meta && <span className="mr-2 text-muted-foreground">{meta.label}</span>}
                {e.message}
              </span>
            </div>
          )
        })}
        <div ref={endRef} />
      </div>
    </section>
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

  const back = { label: "Tasks", to: "/agents" }
  if (detail.isError && !job) return compact
    ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
    : <><PageHeader title="Task" back={back} /><PageContent><ErrorState error={detail.error} onRetry={() => void detail.refetch()} /></PageContent></>
  if (detail.isPending) {
    return compact ? (
      <Skeleton className="h-24 w-full rounded-lg" />
    ) : (
      <>
        <PageHeader title="Task" back={back} />
        <PageContent>
          <div className="space-y-3" role="status" aria-label="Loading task">
            <Skeleton className="h-4 w-48" />
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
          </div>
        </PageContent>
      </>
    )
  }

  if (!job) {
    return compact
      ? <div className="text-sm text-muted-foreground p-3 text-center">Task not found</div>
      : <><PageHeader title="Task" back={back} /><PageContent><div className="py-12 text-center text-sm text-muted-foreground">Task not found</div></PageContent></>
  }

  const StatusIcon = STATUS_ICON[job.status] || Clock
  const isRunning = job.status === "running"

  const duration = taskDuration(job)

  const formatDuration = (s: number) => {
    if (s < 60) return `${s}s`
    if (s >= 86400) return `${Math.floor(s / 86400)}d`
    if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
    return `${Math.floor(s / 60)}m ${s % 60}s`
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
      <div
        className="cursor-pointer rounded-lg bg-[var(--gtm-tile)] p-3 space-y-2 hover:bg-[var(--gtm-well)] transition-colors"
        onClick={() => navigate(`/agents/${job.id}`)}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <Link to={`/agents/${job.id}`} className="block text-sm font-medium truncate" onClick={e => e.stopPropagation()}>{job.query}</Link>
            <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
              {job.status !== "done" && <>
                <StatusIcon className={cn("size-3.5", STATUS_COLORS[job.status], isRunning && "animate-spin")} aria-hidden="true" />
                <span className="capitalize">{job.status}</span>
              </>}
              {job.leads_found > 0 && <span>{job.leads_found} qualified</span>}
              {duration > 0 && <span>{formatDuration(duration)}</span>}
            </div>
          </div>
          {canEdit && job.status === "done" && job.leads_found > 0 && (
            <Button type="button" variant="ghost" size="icon-xs" onClick={handleOpenInWorkbook}
              aria-label="Open in workbook" title="Open in workbook">
              <Database aria-hidden="true" />
            </Button>
          )}
        </div>
        {job.stages?.length > 0 && job.status !== "done" && <CompactStageProgress stages={job.stages} />}
      </div>
    )
  }

  // ── Full mode (detail page) — compact single-screen layout ────

  const sourceStages = (job.stages || []).filter(s =>
    ["maps", "web", "directories", "linkedin", "job_boards", "review_sites", "registry_sources"].includes(s.stage)
  )
  const totalDiscovered = sourceStages.reduce((sum, s) => sum + s.output_count, 0)
  const dedupStage = job.stages?.find(s => s.stage === "dedup")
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

  const busy = action.isPending
  const openWorkbook = async () => {
    try {
      const { createWorkbookFromJobs } = await import("@/lib/workbook-api")
      const wb = await createWorkbookFromJobs({ job_ids: [job.id] })
      toast.success(`Workbook "${wb.name}" created`)
      navigate(`/workbooks/${wb.id}`)
    } catch {
      toast.error("Failed to create workbook")
    }
  }
  const stageCount = (job.stages || []).length
  const created = taskCreatedAt(job.created_at)
  const facts = [
    (job.intent || "market_search").replace(/_/g, " "),
    created ? created.toLocaleString() : "Time unavailable",
    duration > 0 ? formatDuration(duration) : "",
  ].filter(Boolean)

  return (
    <>
      <PageHeader
        title={job.query}
        back={back}
        meta={job.status !== "done" ? <StatusBadge tone={job.status === "failed" ? "danger" : job.status === "running" ? "accent" : "neutral"} dot={isRunning}>{job.status}</StatusBadge> : undefined}
        actions={canEdit ? <>
          {(job.status === "running" || job.status === "pending") && (
            <Button variant="outline" disabled={busy} onClick={async () => { await action.mutateAsync("cancel") }}>
              <StopCircle /> Stop
            </Button>
          )}
          {(job.status === "failed" || job.status === "cancelled") && (
            <Button variant="outline" disabled={busy} onClick={async () => { await action.mutateAsync("retry") }}>
              <RefreshCw /> Retry
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="More" title="More"
              className="inline-flex shrink-0 items-center justify-center size-8 pointer-coarse:size-11 rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors">
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem disabled={busy} onClick={async () => {
                if (await action.mutateAsync("remove")) navigate("/agents")
              }}>
                <FileX2 className="size-4 mr-2" /> Remove task and keep leads
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} className="text-destructive focus:text-destructive" onClick={async () => {
                if (!await confirm({ title: `Delete task “${job.query}”?`, description: "Its leads are deleted too. This cannot be undone.", confirmLabel: "Delete task and leads", destructive: true })) return
                if (await action.mutateAsync("delete")) navigate("/agents")
              }}>
                <Trash2 className="size-4 mr-2" /> Delete task and leads
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {job.status === "done" && qualifiedCount > 0 && (
            <Button disabled={busy} onClick={openWorkbook}><Database /> Open in workbook</Button>
          )}
        </> : undefined}
      />
      <PageContent>
        {detail.isError && <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />}
        <p className="-mb-4 text-[13px] capitalize text-muted-foreground">{facts.join(" · ")}</p>

        <Stats items={[
          { label: "Discovered", value: totalDiscovered },
          { label: "Unique", value: dedupStage?.output_count ?? 0 },
          { label: "Contactable", value: postValidateStage?.output_count ?? 0 },
          { label: "Qualified", value: qualifiedCount, note: qualityStage?.rejected_count ? `-${qualityStage.rejected_count}` : unqualifiedLeads ? `-${unqualifiedLeads}` : undefined },
          ...(storeStage ? [{ label: "Stored", value: storeStage.output_count }] : []),
        ]} />

        {legacyQualityMismatch && (
          <div role="note" className="flex items-start gap-2 rounded-lg bg-[var(--gtm-tile)] p-3 text-[13px]">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
            <div>
              <div className="font-medium">No actionable leads in this task</div>
              <div className="mt-0.5 text-muted-foreground">
                {leads.length} legacy candidates were stored, but all are unqualified. Treat them as rejected source documents, not outreach-ready companies.
              </div>
            </div>
          </div>
        )}

        {job.error && <div role="alert" className="text-sm text-destructive"><strong>Error:</strong> {job.error}</div>}

        <LiveActivityFeed events={activity} isRunning={isRunning} />

        <section aria-label="Pipeline" className="space-y-3">
          <SectionHeading title="Pipeline" action={stageCount > 0 ? <span className="text-[13px] text-muted-foreground tabular-nums">{completedStages}/{totalStages} · {pipelinePct}%</span> : undefined} />
          <div>
            {(job.stages || []).map(stage => <StageRow key={stage.id} stage={stage} />)}
          </div>
          {stageCount === 0 && <p className="py-3 text-[13px] text-muted-foreground">No stages recorded</p>}
        </section>

        {leadList.isError && <div role="alert" className="flex items-center gap-3 text-sm">Task leads are unavailable. <Button variant="outline" disabled={leadList.isFetching} onClick={() => void leadList.refetch()}>Retry leads</Button></div>}
        {leads.length > 0 && (
          <section aria-label="Leads" className="space-y-3">
            <SectionHeading title={unqualifiedLeads > 0 ? "Stored candidates" : "Qualified leads"} action={<span className="text-[13px] text-muted-foreground tabular-nums">{leads.length}</span>} />
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="px-3 py-2 font-medium bg-[var(--gtm-well)] rounded-l-md">Company</th>
                    <th className="px-3 py-2 font-medium bg-[var(--gtm-well)]">Email</th>
                    <th className="px-3 py-2 font-medium bg-[var(--gtm-well)] max-sm:hidden">City</th>
                    <th className="px-3 py-2 font-medium bg-[var(--gtm-well)]">Score</th>
                    <th className="px-3 py-2 font-medium bg-[var(--gtm-well)] rounded-r-md max-sm:hidden">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.slice(0, 20).map(lead => (
                    <tr
                      key={lead.id}
                      className="hover:bg-[var(--gtm-hover)] cursor-pointer transition-colors"
                      onClick={event => { if (!(event.target as Element).closest("a")) navigate(`/leads/${lead.id}`) }}
                    >
                      <td className="px-3 py-2 font-medium truncate max-w-[180px]"><Link className="hover:underline focus-visible:underline" to={`/leads/${lead.id}`}>{lead.company || "View lead"}</Link></td>
                      <td className="px-3 py-2 text-muted-foreground truncate max-w-[200px]">{lead.email || "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground max-sm:hidden">{lead.city || "—"}</td>
                      <td className="px-3 py-2">
                        {lead.score_tier && (
                          <Badge variant="outline" aria-label={`${lead.score_tier} tier, score ${lead.score}`}>
                            <TierIcon tier={lead.score_tier} className="size-3" />{lead.score}
                          </Badge>
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground max-sm:hidden">{lead.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {leads.length > 20 && (
                <div className="py-2 text-center text-[13px] text-muted-foreground">
                  +{leads.length - 20} more leads
                </div>
              )}
            </div>
          </section>
        )}
      </PageContent>
    </>
  )
}

export default TaskDetailCard
