import React, { useState, useEffect, useMemo } from "react"
import { useConfirm } from "@/components/dialog-provider"
import { useNavigate } from "react-router-dom"
import { toast } from "@/lib/notify"
import {
  CheckCircle2, XCircle, Clock, Loader2, Play,
  LayoutList, LayoutGrid, MoreHorizontal,
  StopCircle, Trash2, RefreshCw, FileX2,
  BookOpen, Send, ExternalLink, Plus,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useJobs, useCollect, useAudiences, useResearchPlaybooks, useCreateResearchPlaybook, usePatchResearchPlaybook, usePlaybookRuns, useStartPlaybookRun, usePlaybookResults, useRetryPlaybookRun, useCancelPlaybookRun } from "@/lib/hooks"
import { TaskDetailCard } from "@/components/task-detail-card"
import type { Job } from "@/lib/api"
import { cn } from "@/lib/utils"
import { taskCreatedAt, taskDuration } from "@/lib/task-time"
import { useRole } from "@/lib/automation-hooks"
import { useTaskAction, clearTasks } from "@/lib/task-actions"
import { ErrorState } from "@/components/states"
import { List, ListRow, PageContent, PageHeader, SectionHeading, ViewState } from "@/design-system/patterns/workbench"
import { NativeSelect } from "@/components/ui/native-select"
import { SectionDisclosure } from "@/components/section-disclosure"

// ── Status Helpers ───────────────────────────────────────────────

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

const filters = ["all", "pending", "running", "done", "failed", "cancelled"] as const
type FilterStatus = typeof filters[number]

interface AgentCapability {
  id: string
  features: string[]
  maturity: "beta" | "supported"
}

function ResearchPlaybooksPanel({ open }: { open: boolean }) {
  const playbooks = useResearchPlaybooks()
  const audiences = useAudiences()
  const create = useCreateResearchPlaybook()
  const patchPlaybook = usePatchResearchPlaybook()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [audienceId, setAudienceId] = useState("")
  const [name, setName] = useState("")
  const [steps, setSteps] = useState([
    { key: "account_signals", name: "Find signals", prompt_template: "Research recent buying signals and strategic priorities for {company} ({website}). Cite every factual claim.", output_format: "text" as const },
    { key: "decision_makers", name: "Map decision makers", prompt_template: "Identify likely decision makers at {company}, using these account signals: {account_signals}. Cite evidence.", output_format: "text" as const },
    { key: "outreach_angle", name: "Create outreach angle", prompt_template: "Create a concise, evidence-backed outreach angle for {company} using {account_signals} and {decision_makers}.", output_format: "text" as const },
  ])
  const [maxMembers, setMaxMembers] = useState(25)
  const [scheduleEnabled, setScheduleEnabled] = useState(false)
  const [scheduleMinutes, setScheduleMinutes] = useState(1440)
  const [capabilities, setCapabilities] = useState<AgentCapability[]>([])
  const runs = usePlaybookRuns(selectedId)
  const launch = useStartPlaybookRun(selectedId)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const results = usePlaybookResults(selectedRunId)
  const retryRun = useRetryPlaybookRun(selectedId, selectedRunId)
  const cancelRun = useCancelPlaybookRun(selectedId, selectedRunId)
  const runRows = useMemo(() => runs.data?.pages.flatMap(page => page.runs) ?? [], [runs.data])
  const resultRows = useMemo(() => results.data?.pages.flatMap(page => page.results) ?? [], [results.data])
  const selectedRun = runRows.find(item => item.id === selectedRunId)

  useEffect(() => {
    if (!selectedId && playbooks.data?.length) setSelectedId(playbooks.data[0].id)
    if (!audienceId && audiences.data?.length) setAudienceId(audiences.data[0].id)
  }, [playbooks.data, audiences.data, selectedId, audienceId])
  useEffect(() => {
    if (runRows.length && !selectedRunId) setSelectedRunId(runRows[0].id)
  }, [runRows, selectedRunId])
  useEffect(() => {
    fetch("/api/research-playbooks/capabilities").then(response => response.ok ? response.json() : Promise.reject()).then(data => setCapabilities(data.capabilities || [])).catch(() => setCapabilities([]))
  }, [])
  const selectedPlaybook = playbooks.data?.find(item => item.id === selectedId)
  useEffect(() => {
    setScheduleEnabled(!!selectedPlaybook?.schedule_audience_id)
    setScheduleMinutes(selectedPlaybook?.schedule_interval_minutes || 1440)
    if (selectedPlaybook?.schedule_audience_id) setAudienceId(selectedPlaybook.schedule_audience_id)
  }, [selectedPlaybook?.id, selectedPlaybook?.schedule_audience_id, selectedPlaybook?.schedule_interval_minutes])

  const add = async () => {
    if (!name.trim() || steps.some(step => !step.name.trim() || step.prompt_template.trim().length < 10)) return
    try {
      const saved = await create.mutateAsync({ name: name.trim(), prompt_template: steps[0].prompt_template.trim(), steps, description: "Reusable multi-step account research play", max_steps: 4, cell_budget_usd: 0.10 })
      setSelectedId(saved.id); setName(""); toast.success("Playbook created")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not create playbook") }
  }
  const run = async () => {
    if (!selectedId || !audienceId) return
    try {
      const started = await launch.mutateAsync({ id: selectedId, audience_id: audienceId, max_members: maxMembers })
      setSelectedRunId(started.id); toast.success("Research queued")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not start playbook") }
  }
  const saveSchedule = async () => {
    if (!selectedId) return
    try {
      await patchPlaybook.mutateAsync({ id: selectedId, body: { schedule_audience_id: scheduleEnabled ? audienceId : null, schedule_interval_minutes: scheduleEnabled ? scheduleMinutes : null } })
      toast.success(scheduleEnabled ? "Schedule saved" : "Schedule disabled")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save schedule") }
  }
    const retrySelectedRun = async () => {
    if (!selectedRunId) return
    try {
      await retryRun.mutateAsync()
      toast.success("Retrying failed profiles")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not retry playbook run") }
    }
    const cancelSelectedRun = async () => {
      if (!selectedRunId) return
      try {
        await cancelRun.mutateAsync()
        toast.success("Run cancelled. Completed profiles kept.")
      } catch (error) { toast.error(error instanceof Error ? error.message : "Could not cancel playbook run") }
    }

  return <div id="task-playbooks" hidden={!open}>
    {open && <div className="space-y-8">
      {!!capabilities.length && <SectionDisclosure label="Capabilities">
        <div className="flex flex-wrap gap-2">{capabilities.map(capability => <Badge key={capability.id} variant={capability.maturity === "supported" ? "default" : "secondary"} title={capability.features.join(", ")}>{capability.id.replaceAll("_", " ")} · {capability.maturity}</Badge>)}</div>
      </SectionDisclosure>}
      <section aria-label="Run a playbook" className="space-y-3">
        <SectionHeading title="Playbooks" />
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <NativeSelect aria-label="Research playbook" value={selectedId ?? ""} onChange={e => { setSelectedId(e.target.value || null); setSelectedRunId(null) }}><option value="">Select playbook</option>{playbooks.data?.map(p => <option key={p.id} value={p.id}>{p.name} · v{p.version}</option>)}</NativeSelect>
          <NativeSelect aria-label="Target audience" value={audienceId} onChange={e => setAudienceId(e.target.value)}><option value="">Select audience</option>{audiences.data?.map(a => <option key={a.id} value={a.id}>{a.name} ({a.member_count})</option>)}</NativeSelect>
          <div className="flex gap-2"><Input aria-label="Maximum profiles" type="number" min={1} max={1000} value={maxMembers} onChange={e => setMaxMembers(Math.max(1, Math.min(1000, Number(e.target.value))))} className="w-20" /><Button disabled={!selectedId || !audienceId || launch.isPending} onClick={run}><Send />Run</Button></div>
        </div>
        {selectedId && <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={scheduleEnabled} onChange={e => setScheduleEnabled(e.target.checked)} className="size-4" /> Repeat every</label>
          <Input aria-label="Schedule interval minutes" type="number" min={15} max={10080} value={scheduleMinutes} onChange={e => setScheduleMinutes(Math.max(15, Math.min(10080, Number(e.target.value))))} disabled={!scheduleEnabled} className="w-24" />
          <span className="text-muted-foreground">min · current audience</span>
          <Button variant="ghost" className="ml-auto" disabled={scheduleEnabled && !audienceId || patchPlaybook.isPending} onClick={saveSchedule}>{patchPlaybook.isPending && <Loader2 className="animate-spin" />} Save schedule</Button>
          {selectedPlaybook?.next_run_at && <span className="w-full text-xs text-muted-foreground">Next: {new Date(selectedPlaybook.next_run_at).toLocaleString()}</span>}
        </div>}
        <SectionDisclosure label="New playbook · $0.10 max/profile">
          <div className="mb-2 flex items-center gap-2">
            <Input aria-label="Playbook name" value={name} onChange={e => setName(e.target.value)} placeholder="Playbook name" />
            <Button variant="ghost" disabled={steps.length >= 8} onClick={() => setSteps(current => [...current, { key: `step_${Date.now()}`, name: `Step ${current.length + 1}`, prompt_template: "Research the next question using prior step outputs and cite evidence.", output_format: "text" as const }])}><Plus /> Step</Button>
          </div>
          <div className="max-h-80 space-y-3 overflow-y-auto">
            {steps.map((step, index) => <div key={`${step.key}-${index}`} className="space-y-1">
              <div className="flex items-center gap-2">
                <Input aria-label={`Step ${index + 1} name`} value={step.name} onChange={e => setSteps(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: e.target.value } : item))} />
                <code className="text-xs text-muted-foreground">{`{${step.key}}`}</code>
                {steps.length > 1 && <Button aria-label={`Remove step ${index + 1}`} variant="ghost" size="icon" onClick={() => setSteps(current => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 /></Button>}
              </div>
              <Textarea aria-label={`Step ${index + 1} prompt`} value={step.prompt_template} onChange={e => setSteps(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, prompt_template: e.target.value } : item))} rows={2} className="text-xs" />
            </div>)}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{"{key}"} = profile field or earlier result</p>
            <Button variant="outline" disabled={!name.trim() || create.isPending || steps.some(step => !step.name.trim() || step.prompt_template.trim().length < 10)} onClick={add}>Create ({steps.length} {steps.length === 1 ? "step" : "steps"})</Button>
          </div>
        </SectionDisclosure>
      </section>
      <section aria-label="Playbook runs" className="space-y-3">
        <SectionHeading title="Runs" />
        <div className="flex items-center gap-2">
          <div className="flex flex-1 gap-1 overflow-x-auto">
            {runRows.map(run => <button key={run.id} onClick={() => setSelectedRunId(run.id)} aria-pressed={selectedRunId === run.id} className={cn("min-h-8 shrink-0 rounded-full px-3 text-[13px] text-muted-foreground hover:bg-[var(--gtm-hover)] pointer-coarse:min-h-11", selectedRunId === run.id && "bg-[var(--gtm-well)] text-foreground")}><span className="font-medium">{run.status}</span> · {run.succeeded}/{run.attempted}</button>)}
            {runs.hasNextPage && <Button variant="ghost" className="shrink-0" disabled={runs.isFetchingNextPage} onClick={() => runs.fetchNextPage()}>{runs.isFetchingNextPage && <Loader2 className="animate-spin" />}Older runs</Button>}
          </div>
          {selectedRun && ["pending", "running"].includes(selectedRun.status) && <Button variant="outline" className="shrink-0" disabled={cancelRun.isPending} onClick={cancelSelectedRun}>{cancelRun.isPending ? <Loader2 className="animate-spin" /> : <StopCircle />}Cancel</Button>}
          {selectedRun && ["failed", "completed_with_errors", "cancelled"].includes(selectedRun.status) && <Button variant="outline" className="shrink-0" disabled={retryRun.isPending} onClick={retrySelectedRun}>{retryRun.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}Retry unfinished</Button>}
        </div>
        <div className="max-h-64 space-y-3 overflow-y-auto">
          {resultRows.map(result => <div key={result.id}>
            <div className="flex items-center gap-2"><a href={`/leads/${result.lead_id}`} className="text-sm font-medium hover:underline">Lead {result.lead_id}</a><ExternalLink className="size-3 text-muted-foreground" aria-hidden="true" />{result.status !== "success" && <Badge variant="secondary" className="text-xs">{result.status}</Badge>}</div>
            <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-[13px] text-muted-foreground">{result.value || result.error || "Waiting…"}</p>
          </div>)}
          {results.hasNextPage && <Button variant="outline" className="w-full" disabled={results.isFetchingNextPage} onClick={() => results.fetchNextPage()}>{results.isFetchingNextPage && <Loader2 className="animate-spin" />}More results</Button>}
          {selectedRunId && !results.isLoading && !resultRows.length && <p className="py-6 text-center text-[13px] text-muted-foreground">No results yet</p>}
          {!selectedRunId && <p className="py-6 text-center text-[13px] text-muted-foreground">No run selected</p>}
        </div>
      </section>
    </div>}
  </div>
}

// ── List Row ─────────────────────────────────────────────────────

/** Finished tasks need no icon; only work in progress and problems do. */
function StatusMark({ status }: { status: string }) {
  if (status === "done") return null
  const Icon = STATUS_ICON[status] || Clock
  return <Icon className={cn(STATUS_COLORS[status], status === "running" && "animate-spin")} />
}

function formatDuration(s: number) {
  if (s >= 86400) return `${Math.floor(s / 86400)}d`
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

function TaskListRow({ job, editable }: { job: Job; editable: boolean }) {
  const duration = taskDuration(job)
  const created = taskCreatedAt(job.created_at)
  return (
    <ListRow
      icon={job.status === "done" ? <span className="size-4" /> : <StatusMark status={job.status} />}
      to={`/agents/${job.id}`}
      title={job.query}
      meta={<>
        <span className="sr-only">{job.status}</span>
        <span>{job.leads_found} {job.leads_found === 1 ? "lead" : "leads"}</span>
        {duration > 0 && <span className="max-sm:hidden">{formatDuration(duration)}</span>}
        {created && <span className="max-sm:hidden">{created.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
      </>}
      trailing={editable ? <TaskActionsMenu job={job} /> : undefined}
    />
  )
}

// ── Card View ────────────────────────────────────────────────────

function TaskCard({ job }: { job: Job }) {
  return <TaskDetailCard jobId={job.id} compact />
}

// ── Main Page ────────────────────────────────────────────────────

export default function AgentsPage() {
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [view, setView] = useState<"list" | "cards">(() => {
    try { return localStorage.getItem("task-view") === "cards" ? "cards" : "list" } catch { return "list" }
  })
  const [filter, setFilter] = useState<FilterStatus>("all")
  const [showPlaybooks, setShowPlaybooks] = useState(false)
  const [showCollect, setShowCollect] = useState(false)
  const [collectQuery, setCollectQuery] = useState("")
  const { data: jobs, isLoading, error, refetch } = useJobs()
  const collect = useCollect()
  const { canEdit } = useRole()
  const [cleaning, setCleaning] = useState(false)
  async function clean(tasks: Job[], action: "delete" | "remove") {
    if (cleaning || !canEdit) return
    setCleaning(true)
    try { await clearTasks(tasks, action) } finally { setCleaning(false) }
  }

  useEffect(() => {
    try { localStorage.setItem("task-view", view) } catch { /* Preference remains in memory. */ }
  }, [view])

  const handleCollect = () => {
    if (collect.isPending || !collectQuery.trim()) return
    const query = collectQuery.trim()
    collect.mutate({ query }, {
      onSuccess: (result) => {
        if (!result.ok) return
        toast.success(`Pipeline started: "${query}"`)
        setCollectQuery("")
        navigate(`/agents/${result.job_id}`)
      },
      onError: (error) => toast.error(error.message || "Could not start pipeline"),
    })
  }

  const filtered = React.useMemo(() => {
    if (!jobs) return []
    if (filter === "all") return jobs
    return jobs.filter(j => j.status === filter)
  }, [jobs, filter])

  return (
    <div className="workbench-page">
      <PageHeader
        title="Tasks"
        actions={<>
          <Button variant="ghost" aria-expanded={showPlaybooks} aria-controls="task-playbooks" onClick={() => setShowPlaybooks(value => !value)}><BookOpen />Playbooks</Button>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="More" title="More"
              className="inline-flex shrink-0 items-center justify-center size-8 pointer-coarse:size-11 rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors">
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onClick={() => setView(view === "list" ? "cards" : "list")}>
                {view === "list" ? <LayoutGrid className="size-4 mr-2" /> : <LayoutList className="size-4 mr-2" />}
                {view === "list" ? "Card view" : "List view"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {canEdit && <Button aria-expanded={showCollect} aria-controls="task-composer" onClick={() => setShowCollect(value => !value)}><Plus />New</Button>}
        </>}
      />
      <PageContent>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <NativeSelect aria-label="Task status" className="w-36" value={filter} onChange={event => setFilter(event.target.value as FilterStatus)}>
              {filters.map(status => <option value={status} key={status}>
                {status === "all" ? "All tasks" : status.charAt(0).toUpperCase() + status.slice(1)} ({status === "all" ? jobs?.length ?? 0 : jobs?.filter(job => job.status === status).length ?? 0})
              </option>)}
            </NativeSelect>
            <span className="flex-1" />
            {canEdit && (jobs?.length ?? 0) > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger disabled={cleaning || !!error} aria-label="Clean up" title="Clean up"
                  className="inline-flex shrink-0 items-center justify-center size-8 pointer-coarse:size-11 rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground cursor-pointer transition-colors"
                >
                  {cleaning ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onClick={async () => {
                    const empty = jobs?.filter(j => j.status === "done" && j.leads_found === 0) || []
                    if (!empty.length) { toast.info("No empty tasks to clear"); return }
                    if (!await confirm({ title: "Remove completed tasks with no qualified leads?", description: `${empty.length} selected. Any stored leads will be kept.`, confirmLabel: "Remove tasks", destructive: true })) return
                    await clean(empty, "remove")
                  }}>
                    <FileX2 className="size-4 mr-2" />
                    Clear tasks with no qualified leads
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={async () => {
                    const done = jobs?.filter(j => j.status === "done") || []
                    if (!done.length) { toast.info("No completed tasks"); return }
                    if (!await confirm({ title: `Remove ${done.length} completed tasks?`, description: "Their leads will be kept.", confirmLabel: `Remove ${done.length} tasks` })) return
                    await clean(done, "remove")
                  }}>
                    <CheckCircle2 className="size-4 mr-2" />
                    Clear all completed (keep leads)
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onClick={async () => {
                      if (!await confirm({ title: `Delete all ${jobs?.length} tasks and their leads?`, description: "This cannot be undone.", confirmLabel: "Delete all tasks", destructive: true })) return
                      await clean(jobs ?? [], "delete")
                    }}
                  >
                    <Trash2 className="size-4 mr-2" />
                    Delete everything
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {canEdit && showCollect && <div id="task-composer" className="flex items-center gap-2">
            <Input autoFocus disabled={collect.isPending}
              placeholder="What should it collect? e.g. Logistics companies in Rotterdam"
              aria-label="New collection query"
              value={collectQuery}
              onChange={(e) => setCollectQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && handleCollect()}
              className="min-w-0 flex-1"
            />
            <Button aria-label="Start collection" onClick={handleCollect} disabled={collect.isPending || !collectQuery.trim()}>
              {collect.isPending ? <Loader2 className="animate-spin" /> : <Play />}
              Start
            </Button>
          </div>}
        </div>

        <ResearchPlaybooksPanel open={showPlaybooks} />

        {error && <ErrorState error={error} onRetry={() => void refetch()} />}
        {isLoading ? (
          <div className={cn(view === "cards" ? "grid grid-cols-1 md:grid-cols-2 gap-3" : "space-y-0.5")}>
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className={view === "cards" ? "h-28" : "h-11"} />
            ))}
          </div>
        ) : error && !jobs ? null : filtered.length === 0 ? (
          <ViewState title={filter !== "all" ? "No matching tasks" : "No tasks yet"} />
        ) : view === "list" ? (
          <List label="Tasks">
            {filtered.map(job => <TaskListRow key={job.id} editable={canEdit && !cleaning} job={job} />)}
          </List>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filtered.map(job => <TaskCard key={job.id} job={job} />)}
          </div>
        )}
      </PageContent>
    </div>
  )
}

// ── Task Actions Menu ────────────────────────────────────────────

function TaskActionsMenu({ job }: { job: Job }) {
  const confirm = useConfirm()
  const action = useTaskAction(job.id)
  const isActive = job.status === "running" || job.status === "pending"
  const isFailed = job.status === "failed" || job.status === "cancelled"

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={action.isPending}
        aria-label={`Actions for task ${job.query}`}
        className="size-8 p-0 sm:opacity-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 transition-opacity inline-flex items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground cursor-pointer"
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {isActive && (
          <DropdownMenuItem
            onClick={(e) => { e.stopPropagation(); action.mutate("cancel") }}
            className="text-destructive focus:text-destructive"
          >
            <StopCircle className="size-4 mr-2" />
            Stop Task
          </DropdownMenuItem>
        )}
        {isFailed && (
          <DropdownMenuItem
            onClick={(e) => { e.stopPropagation(); action.mutate("retry") }}
          >
            <RefreshCw className="size-4 mr-2" />
            Retry Task
          </DropdownMenuItem>
        )}
        {(isActive || isFailed) && <DropdownMenuSeparator />}
        <DropdownMenuItem
          onClick={(e) => { e.stopPropagation(); action.mutate("remove") }}
        >
          <FileX2 className="size-4 mr-2" />
          Remove Task (Keep Leads)
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={async (e) => {
            e.stopPropagation()
            if (await confirm({ title: `Delete task “${job.query}”?`, description: "Its leads are deleted too. This cannot be undone.", confirmLabel: "Delete task and leads", destructive: true })) {
              action.mutate("delete")
            }
          }}
          className="text-destructive focus:text-destructive"
        >
          <Trash2 className="size-4 mr-2" />
          Delete Task & Leads
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
