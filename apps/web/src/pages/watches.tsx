// Intent Watches page (spec §1.3).
//
// Replaces the scaffold placeholder with the full slice:
//   * 404 (INTENT_POLLER_ENABLED off)            → FeatureDisabled variant="flag-off"
//   * 409 (intent_poller_requires_pg_lead_store) → FeatureDisabled variant="dependency"
//   * WatchList   — next-poll / disabled / fail-count + enable·pause·delete (ConfirmDialog on delete)
//   * WatchBuilder — kind→target→interval→signal_types (per-kind set) + optional lead_id + webhook rule
//   * WatchDetail  — Poll now (202 already_queued / 409 disabled / two distinct 429) + SignalFeed
//
// All data access goes through the scaffold hooks (useWatches / useWatch /
// useWatchSignals + mutations). Watch mutations require editor/admin → wrapped
// in <Gate need="editor"> for proactive disable + tooltip; the reactive 403
// handler in the mutation hooks remains the backstop. Reads are any member.

import { useEffect, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import {
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react"
import { toast } from "@/lib/notify"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import { ConfirmDialog } from "@/components/confirm-dialog"
import { ErrorState, Loading } from "@/components/states"
import {
  List,
  ListRow,
  PageContent,
  PageHeader,
  SectionHeading,
  Stats,
  StatusBadge,
  ViewState,
} from "@/design-system/patterns/workbench"
import {
  FeatureDisabled,
  FeatureDisabledFromError,
  isFeatureDisabledError,
} from "@/components/feature-disabled"
import { SectionDisclosure } from "@/components/section-disclosure"
import { SignalFeed } from "@/components/signal-feed"
import { Gate, useCanRole } from "@/components/gate"

import {
  apiErrorMessage,
  useCreateWatch,
  useDeleteWatch,
  useFlags,
  usePatchWatch,
  usePollWatch,
  useWatch,
  useWatchSignals,
  useWatches,
} from "@/lib/automation-hooks"
import {
  WATCH_KIND_SIGNAL_TYPES,
  type ApiError,
  type CreatableWatchKind,
  type Watch,
  type WatchCreate,
  type WatchInterval,
  type WatchKind,
} from "@/lib/api"

const FEATURE = "Watches"

const KIND_LABELS: Record<WatchKind | "job_change", string> = {
  funding: "Funding",
  hiring: "Hiring",
  feed: "Feed",
  company: "Company",
  account_group: "Account group",
  job_change: "Job change",
}

const KINDS: CreatableWatchKind[] = ["funding", "hiring", "feed", "company"]
const INTERVALS: WatchInterval[] = ["daily", "hourly", "weekly"]

const SIGNAL_TYPE_LABELS: Record<string, string> = {
  company_funded: "Company funded",
  executive_hired: "Executive hired",
  hiring_surge: "Hiring surge",
  new_tech_adopted: "New tech adopted",
  news: "News",
  partnership_hiring: "Partnership hiring",
  leadership_change: "Leadership change",
  funding: "Funding",
  pricing_page_change: "Pricing-page change",
}

function signalTypeLabel(t: string): string {
  return Object.hasOwn(SIGNAL_TYPE_LABELS, t) ? SIGNAL_TYPE_LABELS[t] : t
}

function watchKindLabel(kind: WatchKind): string {
  // The API can also return job-change watches created outside this builder.
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind] : kind
}

/** Relative "next poll" / "last polled" helper for ISO timestamps. */
function formatRelative(iso: string | null): string | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  const diff = t - Date.now()
  const abs = Math.abs(diff)
  const mins = Math.round(abs / 60000)
  const hours = Math.round(abs / 3600000)
  const days = Math.round(abs / 86400000)
  if (mins === 0) return diff > 0 ? "due now" : "just now"
  let rel: string
  if (mins < 60) rel = `${mins}m`
  else if (hours < 24) rel = `${hours}h`
  else rel = `${days}d`
  return diff >= 0 ? `next ${rel}` : `${rel} ago`
}

// ════════════════════════════════ Page ═════════════════════════════════════

type View = { name: "list" } | { name: "create" } | { name: "detail"; id: string }

export default function WatchesPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const initialTarget = searchParams.get("target") || ""
  const view: View = searchParams.get("id")
    ? { name: "detail", id: searchParams.get("id") as string }
    : searchParams.get("create") === "1"
      ? { name: "create" }
      : { name: "list" }
  const flags = useFlags()
  const watches = useWatches(
    view.name === "list" && flags.data?.intent_poller_enabled === true && flags.data.pg_lead_store,
  )

  if (flags.isPending) return <WatchFrame><Loading rows={4} /></WatchFrame>
  if (flags.isError) return <WatchFrame><ErrorState error={flags.error} onRetry={() => flags.refetch()} /></WatchFrame>

  // 404 (flag off) → flag-off screen; 409 (PG dep) → dependency screen.
  if (view.name === "list" && !watches.data && isFeatureDisabledError(watches.error)) {
    return <FeatureDisabledFromError error={watches.error} feature={FEATURE} />
  }
  // Proactive flag checks (avoid a flash before the query resolves).
  if (flags.data && !flags.data.intent_poller_enabled) {
    return <FeatureDisabled variant="flag-off" feature={FEATURE} />
  }
  if (flags.data && !flags.data.pg_lead_store) {
    return <FeatureDisabled variant="dependency" feature={FEATURE} />
  }

  if (view.name === "create") {
    return (
      <WatchBuilder
        key={initialTarget}
        initialTarget={initialTarget}
        onCancel={() => {
          navigate("/watches")
        }}
        onCreated={(id) => navigate(`/watches?id=${encodeURIComponent(id)}`)}
      />
    )
  }
  if (view.name === "detail") {
    return (
      <WatchDetail key={view.id} id={view.id} onBack={() => navigate("/watches")} />
    )
  }

  return (
    <WatchListView
      query={watches}
      onCreate={() => navigate("/watches?create=1")}
      onOpen={(id) => navigate(`/watches?id=${encodeURIComponent(id)}`)}
    />
  )
}

// ════════════════════════════════ List ═════════════════════════════════════

/** Loading and error states keep the page header, so the frame never jumps. */
function WatchFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="workbench-page">
      <PageHeader title={FEATURE} />
      <PageContent>{children}</PageContent>
    </div>
  )
}

function WatchListView({
  query,
  onCreate,
  onOpen,
}: {
  query: ReturnType<typeof useWatches>
  onCreate: () => void
  onOpen: (id: string) => void
}) {
  const { allowed: canEdit } = useCanRole("editor")
  const watches = query.data?.pages.flatMap(page => page.watches) ?? []

  const newButton = (
    <Gate need="editor">
      <Button onClick={onCreate}>
        <Plus /> New watch
      </Button>
    </Gate>
  )

  return (
    <div className="workbench-page">
      <PageHeader
        title={FEATURE}
        meta={!canEdit ? "Read only" : undefined}
        actions={watches.length > 0 ? newButton : null}
      />
      <PageContent>
        {query.isLoading ? (
          <Loading rows={4} />
        ) : query.isError && !watches.length ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : watches.length === 0 ? (
          <ViewState title="No watches yet" action={newButton} />
        ) : (
          <div className="flex flex-col gap-3">
            <List label="Watches">
              {watches.map((w) => (
                <WatchRow key={w.id} watch={w} onOpen={onOpen} />
              ))}
            </List>
            <LoadMore query={query} />
          </div>
        )}
      </PageContent>
    </div>
  )
}

function LoadMore({ query }: { query: ReturnType<typeof useWatches> | ReturnType<typeof useWatchSignals> }) {
  if (query.isError && !query.isFetchNextPageError) {
    return (
      <div role="alert" className="text-sm">
        Refresh failed. Showing previous results.{" "}
        <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry refresh</Button>
      </div>
    )
  }
  if (!query.hasNextPage) return null
  return (
    <div className="flex flex-col items-center gap-2 py-2">
      {query.isFetchNextPageError && <p role="alert" className="text-sm">{apiErrorMessage(query.error)}</p>}
      <Button variant="outline" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? "Loading…" : query.isFetchNextPageError ? "Retry loading more" : "Load more"}
      </Button>
    </div>
  )
}

function WatchRow({
  watch,
  onOpen,
}: {
  watch: Watch
  onOpen: (id: string) => void
}) {
  const patch = usePatchWatch()
  const del = useDeleteWatch()
  const editAllowed = useCanRole("editor").allowed
  const [confirmOpen, setConfirmOpen] = useState(false)
  const nextPoll = watch.enabled ? formatRelative(watch.next_poll_at) : null

  const toggleEnabled = () =>
    patch.mutate({ id: watch.id, body: { enabled: !watch.enabled } })

  return (
    <>
      <ListRow
        title={watch.target}
        onClick={() => onOpen(watch.id)}
        detail={[watchKindLabel(watch.kind), watch.interval, nextPoll].filter(Boolean).join(" · ")}
        meta={
          <>
            {!watch.enabled && <StatusBadge>Paused</StatusBadge>}
            {watch.consecutive_failures > 0 && (
              <span title={watch.last_error ?? "Recent poll failures"}>
                <StatusBadge tone="warning">
                  {watch.consecutive_failures} fail{watch.consecutive_failures === 1 ? "" : "s"}
                </StatusBadge>
              </span>
            )}
          </>
        }
        trailing={
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Actions for ${watch.target}`}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted pointer-coarse:size-11"
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onOpen(watch.id)}>
                View details
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!editAllowed || patch.isPending}
                onClick={toggleEnabled}
              >
                {watch.enabled ? (
                  <>
                    <Pause className="size-3.5" /> Pause
                  </>
                ) : (
                  <>
                    <Play className="size-3.5" /> Enable
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                disabled={!editAllowed}
                onClick={() => setConfirmOpen(true)}
              >
                <Trash2 className="size-3.5" /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Delete watch?"
        description={`Permanently stop watching “${watch.target}”? Existing signals stay.`}
        confirmLabel="Delete"
        destructive
        pending={del.isPending}
        onConfirm={() =>
          del.mutate(watch.id, {
            onSuccess: () => {
              toast.success("Watch deleted")
              setConfirmOpen(false)
            },
          })
        }
      />
    </>
  )
}

// ═══════════════════════════════ Builder ═══════════════════════════════════

function WatchBuilder({
  initialTarget,
  onCancel,
  onCreated,
}: {
  initialTarget?: string
  onCancel: () => void
  onCreated: (id: string) => void
}) {
  const create = useCreateWatch()
  const { allowed: canEdit } = useCanRole("editor")

  const [kind, setKind] = useState<CreatableWatchKind>(initialTarget ? "company" : "funding")
  const [target, setTarget] = useState(initialTarget || "")
  const [interval, setInterval] = useState<WatchInterval>("daily")
  const [leadId, setLeadId] = useState("")
  const [showOptions, setShowOptions] = useState(false)
  const [createWebhook, setCreateWebhook] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState("")
  const [webhookErr, setWebhookErr] = useState<string | null>(null)

  // signal_types default to all-checked for the kind (mirrors backend default).
  const allowed = WATCH_KIND_SIGNAL_TYPES[kind]
  const [selectedTypes, setSelectedTypes] = useState<string[]>(allowed)

  // When kind changes, reset the allowed set to all-checked.
  const onKindChange = (next: CreatableWatchKind) => {
    setKind(next)
    setSelectedTypes(WATCH_KIND_SIGNAL_TYPES[next])
  }

  const toggleType = (t: string, checked: boolean) => {
    setSelectedTypes((prev) =>
      checked ? [...new Set([...prev, t])] : prev.filter((x) => x !== t),
    )
  }

  const targetValid = target.trim().length > 0
  const leadIdValid = leadId.trim() === "" || (
    /^\d+$/.test(leadId.trim()) && Number(leadId) > 0 && Number(leadId) <= 2_147_483_647
  )
  const webhookUrlValid =
    !createWebhook ||
    /^https?:\/\/[^\s@]+$/.test(webhookUrl.trim()) // http/https, no embedded credentials (@)
  const hasTypes = selectedTypes.length > 0

  const canSubmit =
    canEdit && targetValid && hasTypes && leadIdValid && webhookUrlValid && !create.isPending

  const submit = () => {
    setWebhookErr(null)
    if (!canSubmit) return
    const body: WatchCreate = {
      kind,
      target: target.trim(),
      interval,
      signal_types: selectedTypes,
    }
    if (leadId.trim()) body.lead_id = Number(leadId.trim())
    if (createWebhook) {
      body.create_webhook_rule = true
      body.webhook_url = webhookUrl.trim()
    }
    create.mutate(body, {
      onSuccess: (data) => {
        toast.success("Watch created")
        onCreated((data as Watch).id)
      },
      onError: (err) => {
        const e = err as ApiError
        if (createWebhook || leadId.trim()) setShowOptions(true)
        // 409 automations_disabled_cannot_create_webhook_rule → inline note.
        if (
          e?.status === 409 &&
          /automations_disabled_cannot_create_webhook_rule/i.test(e.detail)
        ) {
          setWebhookErr("Webhook rules need Automations enabled.")
        } else if (e?.status === 422 && /webhook|http/i.test(e.detail ?? "")) {
          setWebhookErr(apiErrorMessage(e))
        }
      },
    })
  }

  return (
    <div className="workbench-page">
      <PageHeader title="New watch" back={{ label: "Back to watches", onClick: onCancel }} />
      <PageContent>
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="watch-kind">Kind</Label>
              <Select value={kind} onValueChange={(v) => v && onKindChange(v as CreatableWatchKind)}>
                <SelectTrigger id="watch-kind" className="w-full pointer-coarse:min-h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {KIND_LABELS[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="watch-interval">Interval</Label>
              <Select
                value={interval}
                onValueChange={(v) => v && setInterval(v as WatchInterval)}
              >
                <SelectTrigger id="watch-interval" className="w-full pointer-coarse:min-h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INTERVALS.map((i) => (
                    <SelectItem key={i} value={i}>
                      {i.charAt(0).toUpperCase() + i.slice(1)}
                      {i === "daily" ? " (default)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="watch-target">Target</Label>
            <Input
              id="watch-target"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder={
                kind === "feed"
                  ? "Feed URL or keyword"
                  : "Company name or domain"
              }
              className="pointer-coarse:min-h-11"
            />
          </div>

          {/* signal_types — fieldset/legend for AT grouping */}
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Signal types</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1 pointer-coarse:gap-y-0">
              {allowed.map((t) => {
                const id = `sigtype-${t}`
                return (
                  <label
                    key={t}
                    htmlFor={id}
                    className="flex min-h-8 cursor-pointer items-center gap-2 text-sm pointer-coarse:min-h-11"
                  >
                    <Checkbox
                      id={id}
                      checked={selectedTypes.includes(t)}
                      onCheckedChange={(c) => toggleType(t, c === true)}
                    />
                    {signalTypeLabel(t)}
                  </label>
                )
              })}
            </div>
            {!hasTypes && (
              <p className="text-destructive">
                Select at least one signal type.
              </p>
            )}
          </fieldset>

          <SectionDisclosure
            label={leadId || createWebhook
              ? [leadId && `Lead ${leadId}`, createWebhook && "Webhook"].filter(Boolean).join(" · ")
              : "Link a lead or webhook"}
            open={showOptions}
            onOpenChange={setShowOptions}
          >
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="watch-lead">
                  Linked lead ID{" "}
                  <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id="watch-lead"
                  value={leadId}
                  onChange={(e) => setLeadId(e.target.value)}
                  placeholder="e.g. 1024"
                  inputMode="numeric"
                  className="max-w-[12rem] pointer-coarse:min-h-11"
                />
                {!leadIdValid && (
                  <p className="text-destructive">
                    Enter a lead ID between 1 and 2147483647.
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col">
                    <Label htmlFor="watch-webhook-switch">
                      Forward signals to a webhook
                    </Label>
                    <span className="text-muted-foreground">
                      Creates an Automations rule.
                    </span>
                  </div>
                  <Switch
                    id="watch-webhook-switch"
                    checked={createWebhook}
                    onCheckedChange={(c) => {
                      setCreateWebhook(c)
                      setWebhookErr(null)
                    }}
                  />
                </div>
                {createWebhook && (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="watch-webhook-url">Webhook URL</Label>
                    <Input
                      id="watch-webhook-url"
                      value={webhookUrl}
                      onChange={(e) => {
                        setWebhookUrl(e.target.value)
                        setWebhookErr(null)
                      }}
                      placeholder="https://example.com/hooks/opengtm"
                      className="pointer-coarse:min-h-11"
                    />
                    {!webhookUrlValid && webhookUrl.trim() !== "" && (
                      <p className="text-destructive">
                        Enter a valid http(s) URL without embedded credentials.
                      </p>
                    )}
                    {webhookErr && (
                      <p className="text-destructive">{webhookErr}</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </SectionDisclosure>

          {!showOptions && (!leadIdValid || !webhookUrlValid || webhookErr) && (
            <p role="alert" className="text-destructive">{webhookErr || "Check the lead ID and webhook settings."}</p>
          )}
          {!canEdit && (
            <p className="text-amber-800 dark:text-amber-300">
              Editor access required.
            </p>
          )}

          <div>
            <Gate need="editor">
              <Button disabled={!canSubmit} onClick={submit}>
                {create.isPending ? "Creating…" : "Create watch"}
              </Button>
            </Gate>
          </div>
        </div>
      </PageContent>
    </div>
  )
}

// ═══════════════════════════════ Detail ════════════════════════════════════

function WatchDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const watchQ = useWatch(id)
  const signalsQ = useWatchSignals(id)
  const patch = usePatchWatch()
  const del = useDeleteWatch()
  const poll = usePollWatch()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [queued, setQueued] = useState<{ previousPoll: string | null } | null>(null)

  const watch = watchQ.data
  const { refetch: refreshWatch } = watchQ
  const { refetch: refreshSignals } = signalsQ

  // A successful POST only queues the work. Check the inexpensive watch record
  // before reloading the feed, which may span many pages.
  useEffect(() => {
    if (!queued) return
    let stopped = false
    let timer: number
    const check = async (delay: number) => {
      const result = await refreshWatch({ cancelRefetch: false })
      if (stopped) return
      if (result.isSuccess && result.data.last_polled_at === queued.previousPoll && delay < 16_000) {
        timer = window.setTimeout(() => void check(delay * 2), delay * 2)
        return
      }
      setQueued(null)
      void refreshSignals()
    }
    timer = window.setTimeout(() => void check(2_000), 2_000)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [queued, refreshWatch, refreshSignals])

  const pollNow = () => {
    if (!watch || queued || poll.isPending) return
    poll.mutate(id, {
      onSuccess: (data) => {
        if (data?.status !== "queued" && data?.status !== "already_queued") {
          toast.error("Could not confirm the poll was queued.")
          return
        }
        setQueued({ previousPoll: watch.last_polled_at })
        if (data.status === "already_queued") {
          toast.info("Poll already queued.")
        } else {
          toast.success("Poll queued.")
        }
      },
    })
  }

  const toggleEnabled = () => {
    if (!watch) return
    patch.mutate({ id, body: { enabled: !watch.enabled } })
  }

  const signals = signalsQ.data?.pages.flatMap(page => page.signals) ?? []
  const editAllowed = useCanRole("editor").allowed

  const back = { label: "Back to watches", onClick: onBack }

  if (watchQ.isLoading || watchQ.isError || !watch) {
    return (
      <div className="workbench-page">
        <PageHeader title="Watch" back={back} />
        <PageContent>
          {watchQ.isLoading ? (
            <Loading rows={3} />
          ) : watchQ.isError ? (
            <ErrorState error={watchQ.error} onRetry={() => watchQ.refetch()} />
          ) : (
            <ViewState title="Watch not found" />
          )}
        </PageContent>
      </div>
    )
  }

  const nextPoll = watch.enabled ? formatRelative(watch.next_poll_at) : null
  const lastPolled = formatRelative(watch.last_polled_at)

  return (
    <div className="workbench-page">
      <PageHeader
        title={watch.target}
        back={back}
        meta={
          <>
            {watchKindLabel(watch.kind)}
            {!watch.enabled && <StatusBadge>Paused</StatusBadge>}
          </>
        }
        actions={
          <>
            <Gate need="editor">
              <Button variant="ghost" disabled={patch.isPending} onClick={toggleEnabled}>
                {watch.enabled ? <><Pause /> Pause</> : <><Play /> Enable</>}
              </Button>
            </Gate>
            {editAllowed && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label="More actions"
                  className="inline-flex size-8 items-center justify-center rounded-md transition-colors hover:bg-muted pointer-coarse:size-11"
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="text-destructive" onClick={() => setConfirmOpen(true)}>
                    <Trash2 className="size-3.5" /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Gate need="editor">
              <Button
                disabled={poll.isPending || !!queued || patch.isPending || !watch.enabled}
                onClick={pollNow}
                title={watch.enabled ? "Poll for new signals now" : "Enable the watch to poll"}
              >
                <RefreshCw className={poll.isPending ? "animate-spin" : ""} />
                {queued ? "Checking…" : "Poll now"}
              </Button>
            </Gate>
          </>
        }
      />
      <PageContent>
        <Stats
          items={[
            {
              label: "Health",
              value: watch.consecutive_failures > 0
                ? `${watch.consecutive_failures} failed`
                : "Healthy",
            },
            { label: "Last polled", value: lastPolled ?? "Never" },
            ...(nextPoll ? [{ label: "Next poll", value: nextPoll.replace(/^next /, "in ") }] : []),
            { label: "Interval", value: watch.interval },
          ]}
        />

        {watch.last_error && (
          <p role="status" className="flex items-start gap-2 text-amber-800 dark:text-amber-300 [overflow-wrap:anywhere]">
            <StatusBadge tone="warning">Last poll error</StatusBadge>
            {watch.last_error}
          </p>
        )}

        <div>
          <SectionHeading title="Latest signals" />
          {signalsQ.isLoading ? (
            <Loading rows={3} />
          ) : signalsQ.isError && !signals.length ? (
            <ErrorState error={signalsQ.error} onRetry={() => signalsQ.refetch()} />
          ) : signals.length === 0 ? (
            <ViewState
              title="No signals yet"
              description={
                !watch.enabled ? "Watch paused." : !queued && editAllowed
                  ? "Use “Poll now” to check early."
                  : undefined
              }
            />
          ) : (
            <>
              <SignalFeed signals={signals} />
              <LoadMore query={signalsQ} />
            </>
          )}
        </div>

        {watch.signal_types.length > 0 && (
          <p className="text-muted-foreground">
            Tracking {watch.signal_types.map(signalTypeLabel).join(", ")}
          </p>
        )}

        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Delete watch?"
          description={`Permanently stop watching “${watch.target}”? Existing signals stay.`}
          confirmLabel="Delete"
          destructive
          pending={del.isPending}
          onConfirm={() =>
            del.mutate(id, {
              onSuccess: () => {
                toast.success("Watch deleted")
                setConfirmOpen(false)
                onBack()
              },
            })
          }
        />
      </PageContent>
    </div>
  )
}
