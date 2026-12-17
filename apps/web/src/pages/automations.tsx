// Automations (rules) + run detail slice (spec §1.2).
//
// View machine (mirrors outreach.tsx): list | create | edit | detail | run.
//   * AUTOMATIONS_ENABLED off → /api/automations/* 404 → <FeatureDisabled flag-off>
//     (also proactively via useFlags, to avoid a flash).
//   * TriggerList: useTriggers + enable/pause/delete (admin-gated).
//   * RuleBuilder: name · trigger (on_signal|on_row_changed|on_row_added|
//     on_schedule[interval]) · scope workbooks (useWorkbooks) · condition
//     (ConditionFieldPicker) · ordered actions (ActionRow) · caps · dry-run
//     preview (client-side spend-cap compare, NO server 402) · Save / Save & Run.
//   * Save & Run returns a fire_key handle → navigate to the rule's run history,
//     match the new TriggerRun by fire_key (fall back to the runs list).
//   * TriggerDetail: recent runs (useRuns, polls while running).
//   * RunDetail: useRun (polls while running) + action_results table.

import { useEffect, useMemo, useState } from "react"
import { MoreHorizontal, Pause, Play, Plus, Trash2 } from "lucide-react"
import { BoolMark } from "@/components/semantic-icons"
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
import { toast } from "@/lib/notify"

import {
  ConditionFieldPicker,
  CONDITION_OPERATORS,
  ActionRow,
  Disclosure,
} from "@/components/builder-primitives"
import { ConfirmDialog } from "@/components/confirm-dialog"
import {
  FeatureDisabled,
  FeatureDisabledFromError,
  isFeatureDisabledError,
} from "@/components/feature-disabled"
import { ErrorState, Loading } from "@/components/states"
import { Gate, useCanRole } from "@/components/gate"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"

import {
  apiErrorMessage,
  useCreateTrigger,
  useDeleteTrigger,
  useFlags,
  usePatchTrigger,
  usePauseTrigger,
  usePreviewTrigger,
  useResumeTrigger,
  useRun,
  useRunTrigger,
  useRuns,
  useTrigger,
  useTriggers,
} from "@/lib/automation-hooks"
import {
  DEFAULT_ACTION_TYPES,
  LEGACY_ACTION_TYPES,
  type ActionType,
  type CreateTriggerRequest,
  type PreviewResult,
  type RuleAction,
  type Trigger,
  type TriggerRun,
  type TriggerType,
} from "@/lib/api"
import { useWorkbooks } from "@/lib/workbook-hooks"

const FEATURE = "Automations"

// ── Labels / small helpers ──────────────────────────────────────────────────

const TRIGGER_TYPE_LABELS: Record<TriggerType, string> = {
  on_signal: "Signal",
  on_row_changed: "Row changed",
  on_row_added: "Row added",
  on_schedule: "Schedule",
  on_audience_enter: "Audience entry",
  on_audience_exit: "Audience exit",
}

const ACTION_TYPE_LABELS: Record<ActionType, string> = {
  re_enrich: "Re-enrich",
  push_crm: "Push to CRM",
  webhook: "Webhook",
  sequencer: "Sequencer (legacy)",
  send_email: "Send email (legacy)",
}

const SCHEDULE_INTERVALS = ["hourly", "daily", "weekly"] as const
const CRM_TYPES = ["hubspot", "salesforce", "attio", "pipedrive"] as const
const WEBHOOK_METHODS = ["POST", "PUT", "GET"] as const

const usd = (n: number) =>
  `$${(Number.isFinite(n) ? n : 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

function relativeTime(iso: string | null): string {
  if (!iso) return "—"
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return "—"
  const diff = Date.now() - t
  const min = Math.round(diff / 60000)
  if (min < 1) return "just now"
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  return `${Math.round(hr / 24)}d ago`
}

const isRunActive = (s: string) => s === "queued" || s === "running"

// ════════════════════════════════ Page ═════════════════════════════════════

type View =
  | { name: "list" }
  | { name: "create" }
  | { name: "edit"; triggerId: string }
  | { name: "detail"; triggerId: string; pendingFireKey?: string }
  | { name: "run"; triggerId: string; runId: string }

export default function AutomationsPage() {
  const flags = useFlags()
  const triggers = useTriggers(undefined, flags.data?.automations_enabled === true)
  const [view, setView] = useState<View>({ name: "list" })

  // Flag-off (404) → feature-disabled screen, driven by the page query error.
  if (isFeatureDisabledError(triggers.error)) {
    return <FeatureDisabledFromError error={triggers.error} feature={FEATURE} />
  }
  // Belt-and-suspenders: proactive flag check (avoids a flash before the query).
  if (flags.data && !flags.data.automations_enabled) {
    return <FeatureDisabled variant="flag-off" feature={FEATURE} />
  }

  if (view.name === "create") {
    return (
      <RuleBuilder
        onCancel={() => setView({ name: "list" })}
        onSaved={(id) => setView({ name: "detail", triggerId: id })}
        onRan={(id, fireKey) =>
          setView({ name: "detail", triggerId: id, pendingFireKey: fireKey })
        }
      />
    )
  }

  if (view.name === "edit") {
    return (
      <RuleBuilder
        editTriggerId={view.triggerId}
        onCancel={() => setView({ name: "detail", triggerId: view.triggerId })}
        onSaved={(id) => setView({ name: "detail", triggerId: id })}
        onRan={(id, fireKey) =>
          setView({ name: "detail", triggerId: id, pendingFireKey: fireKey })
        }
      />
    )
  }

  if (view.name === "detail") {
    return (
      <TriggerDetail
        triggerId={view.triggerId}
        pendingFireKey={view.pendingFireKey}
        onBack={() => setView({ name: "list" })}
        onEdit={() => setView({ name: "edit", triggerId: view.triggerId })}
        onOpenRun={(runId) =>
          setView({ name: "run", triggerId: view.triggerId, runId })
        }
      />
    )
  }

  if (view.name === "run") {
    return (
      <RunDetail
        runId={view.runId}
        onBack={() => setView({ name: "detail", triggerId: view.triggerId })}
      />
    )
  }

  // list
  const create = () => setView({ name: "create" })
  return (
    <div className="workbench-page">
      <PageHeader
        title="Automations"
        actions={
          !!triggers.data?.length && (
            <Gate need="admin">
              <Button onClick={create}>
                <Plus /> New rule
              </Button>
            </Gate>
          )
        }
      />
      <PageContent>
        {flags.isError && !flags.data ? (
          <ErrorState error={flags.error} onRetry={() => flags.refetch()} />
        ) : flags.isPending || triggers.isLoading ? (
          <Loading rows={4} />
        ) : triggers.isError ? (
          <ErrorState error={triggers.error} onRetry={() => triggers.refetch()} />
        ) : !triggers.data || triggers.data.length === 0 ? (
          <ViewState
            title="No rules yet"
            action={
              <Gate need="admin">
                <Button onClick={create}>
                  <Plus /> New rule
                </Button>
              </Gate>
            }
          />
        ) : (
          <TriggerList
            triggers={triggers.data}
            onOpen={(id) => setView({ name: "detail", triggerId: id })}
          />
        )}
      </PageContent>
    </div>
  )
}

// ════════════════════════════════ List ═════════════════════════════════════

function TriggerList({
  triggers,
  onOpen,
}: {
  triggers: Trigger[]
  onOpen: (id: string) => void
}) {
  const { allowed: canAdmin, reason } = useCanRole("admin")
  const pause = usePauseTrigger()
  const resume = useResumeTrigger()
  const del = useDeleteTrigger()
  const [confirmDelete, setConfirmDelete] = useState<Trigger | null>(null)

  return (
    <>
      <List label="Rules">
        {triggers.map((t) => (
          <ListRow
            key={t.id}
            title={t.name}
            detail={`${TRIGGER_TYPE_LABELS[t.trigger_type] ?? t.trigger_type} · ${
              t.last_fired_at ? `fired ${relativeTime(t.last_fired_at)}` : "never fired"
            }`}
            meta={!t.enabled ? <StatusBadge>Paused</StatusBadge> : undefined}
            onClick={() => onOpen(t.id)}
            trailing={
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Actions for ${t.name}`}
                    />
                  }
                >
                  <MoreHorizontal aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => onOpen(t.id)}>
                    Open
                  </DropdownMenuItem>
                  {t.enabled ? (
                    <DropdownMenuItem
                      disabled={!canAdmin || pause.isPending}
                      onClick={() => pause.mutate(t.id)}
                    >
                      <Pause className="size-3.5" /> Pause
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      disabled={!canAdmin || resume.isPending}
                      onClick={() => resume.mutate(t.id)}
                    >
                      <Play className="size-3.5" /> Enable
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!canAdmin}
                    className="text-destructive"
                    onClick={() => setConfirmDelete(t)}
                  >
                    <Trash2 className="size-3.5" /> Delete
                  </DropdownMenuItem>
                  {!canAdmin && (
                    <p className="px-2 py-1 text-xs text-muted-foreground">
                      {reason}
                    </p>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            }
          />
        ))}
      </List>

      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(o) => !o && setConfirmDelete(null)}
        title="Delete rule?"
        description={
          confirmDelete
            ? `Permanently delete “${confirmDelete.name}” and its run history reference?`
            : undefined
        }
        destructive
        confirmLabel="Delete"
        pending={del.isPending}
        onConfirm={() => {
          if (!confirmDelete) return
          const id = confirmDelete.id
          del.mutate(id, {
            onSuccess: () => {
              toast.success("Rule deleted")
              setConfirmDelete(null)
            },
          })
        }}
      />
    </>
  )
}

// ═══════════════════════════════ Builder ════════════════════════════════════

/** UI-friendly action shape; serialized to RuleAction on save. */
interface UIAction {
  type: ActionType
  // re_enrich
  columnIds: string[]
  // push_crm
  crmType: string
  crmFields: { k: string; v: string }[]
  // webhook
  webhookUrl: string
  webhookMethod: string
  webhookBody: string
  webhookSecretRef: string
  // legacy (read-only passthrough)
  legacyConfig?: Record<string, unknown>
  readOnly?: boolean
}

function emptyAction(type: ActionType): UIAction {
  return {
    type,
    columnIds: [],
    crmType: "hubspot",
    crmFields: [],
    webhookUrl: "",
    webhookMethod: "POST",
    webhookBody: "",
    webhookSecretRef: "",
  }
}

function actionToUI(a: RuleAction, allowLegacy: boolean): UIAction {
  const c = a.config ?? {}
  const ui = emptyAction(a.type)
  if (a.type === "re_enrich") {
    ui.columnIds = Array.isArray(c.column_ids) ? (c.column_ids as string[]) : []
  } else if (a.type === "push_crm") {
    ui.crmType = typeof c.type === "string" ? c.type : "hubspot"
    const fm = (c.field_map ?? {}) as Record<string, unknown>
    ui.crmFields = Object.entries(fm).map(([k, v]) => ({ k, v: String(v) }))
  } else if (a.type === "webhook") {
    ui.webhookUrl = typeof c.url === "string" ? c.url : ""
    ui.webhookMethod = typeof c.method === "string" ? c.method : "POST"
    ui.webhookBody = c.body ? JSON.stringify(c.body, null, 2) : ""
    ui.webhookSecretRef =
      typeof c.header_secret_ref === "string" ? c.header_secret_ref : ""
  } else {
    // sequencer / send_email — keep config, render read-only when legacy is off
    ui.legacyConfig = c
    ui.readOnly = !allowLegacy
  }
  return ui
}

/** Returns a serialized action or an error string. */
function uiToAction(a: UIAction): { action?: RuleAction; error?: string } {
  switch (a.type) {
    case "re_enrich":
      if (a.columnIds.length === 0)
        return { error: "Re-enrich needs at least one column." }
      return { action: { type: a.type, config: { column_ids: a.columnIds } } }
    case "push_crm": {
      const field_map: Record<string, string> = {}
      for (const { k, v } of a.crmFields) {
        if (k.trim()) field_map[k.trim()] = v
      }
      return {
        action: { type: a.type, config: { type: a.crmType, field_map } },
      }
    }
    case "webhook": {
      const url = a.webhookUrl.trim()
      try {
        const u = new URL(url)
        if (u.protocol !== "http:" && u.protocol !== "https:")
          return { error: "Webhook URL must be http(s)." }
        if (u.username || u.password)
          return { error: "Webhook URL must not embed credentials." }
      } catch {
        return { error: "Webhook URL is not a valid URL." }
      }
      const config: Record<string, unknown> = { url, method: a.webhookMethod }
      if (a.webhookBody.trim()) {
        try {
          config.body = JSON.parse(a.webhookBody)
        } catch {
          return { error: "Webhook body must be valid JSON." }
        }
      }
      if (a.webhookSecretRef.trim())
        config.header_secret_ref = a.webhookSecretRef.trim()
      return { action: { type: a.type, config } }
    }
    default:
      return { action: { type: a.type, config: a.legacyConfig ?? {} } }
  }
}

function move<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length) return arr
  const copy = [...arr]
  const [item] = copy.splice(from, 1)
  copy.splice(to, 0, item)
  return copy
}

function RuleBuilder({
  editTriggerId,
  onCancel,
  onSaved,
  onRan,
}: {
  editTriggerId?: string
  onCancel: () => void
  onSaved: (id: string) => void
  onRan: (id: string, fireKey: string) => void
}) {
  const flags = useFlags()
  const allowLegacy = flags.data?.allow_legacy_outreach ?? false
  const workbooks = useWorkbooks()
  const existing = useTrigger(editTriggerId ?? null)
  const create = useCreateTrigger()
  const patch = usePatchTrigger()
  const preview = usePreviewTrigger()
  const run = useRunTrigger()
  const { allowed: canAdmin } = useCanRole("admin")

  // form state
  const [name, setName] = useState("")
  const [triggerType, setTriggerType] = useState<TriggerType>("on_row_added")
  const [interval, setIntervalVal] = useState<string>("daily")
  const [scopeIds, setScopeIds] = useState<string[]>([])
  const [condition, setCondition] = useState("")
  const [actions, setActions] = useState<UIAction[]>([])
  const [maxSpend, setMaxSpend] = useState<string>("")
  const [maxActions, setMaxActions] = useState<string>("")
  const [stopOnError, setStopOnError] = useState(true)

  // derived
  const [savedId, setSavedId] = useState<string | null>(editTriggerId ?? null)
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null)
  const [conditionError, setConditionError] = useState<string | null>(null)
  const [runOpen, setRunOpen] = useState(false)
  const [hydrated, setHydrated] = useState(!editTriggerId)

  // hydrate when editing
  useEffect(() => {
    if (!editTriggerId || hydrated || !existing.data) return
    const t = existing.data
    setName(t.name)
    setTriggerType(t.trigger_type)
    const cfgInterval = t.trigger_config?.interval
    if (typeof cfgInterval === "string") setIntervalVal(cfgInterval)
    setScopeIds(t.scope_workbook_ids ?? [])
    setCondition(t.condition ?? "")
    setActions((t.actions ?? []).map((a) => actionToUI(a, allowLegacy)))
    setMaxSpend(
      t.max_spend_usd_per_day != null ? String(t.max_spend_usd_per_day) : "",
    )
    setMaxActions(
      t.max_actions_per_day != null ? String(t.max_actions_per_day) : "",
    )
    setStopOnError(t.stop_on_error)
    setSavedId(t.id)
    setHydrated(true)
  }, [editTriggerId, hydrated, existing.data, allowLegacy])

  // scoped columns from selected workbooks (for condition fields + re_enrich)
  const scopedColumns = useMemo(() => {
    const wbs = workbooks.data?.workbooks ?? []
    const seen = new Set<string>()
    const out: { id: string; name: string }[] = []
    for (const wb of wbs) {
      if (!scopeIds.includes(wb.id)) continue
      for (const col of wb.columns_config ?? []) {
        if (seen.has(col.id)) continue
        seen.add(col.id)
        out.push({ id: col.id, name: col.name })
      }
    }
    return out
  }, [workbooks.data, scopeIds])

  const cap = maxSpend.trim() === "" ? null : Number(maxSpend)
  const overCap =
    cap != null &&
    !Number.isNaN(cap) &&
    previewResult != null &&
    previewResult.projected_total_usd > cap

  const addActionTypes: ActionType[] = [
    ...DEFAULT_ACTION_TYPES,
    ...(allowLegacy ? LEGACY_ACTION_TYPES : []),
  ]

  // ── validation + serialization ────────────────────────────────────────────
  function buildRequest(): { body?: CreateTriggerRequest; error?: string } {
    if (!name.trim()) return { error: "Name is required." }
    if (triggerType === "on_schedule" && !interval)
      return { error: "Scheduled rules need an interval." }
    if (actions.length === 0) return { error: "Add at least one action." }
    const serialized: RuleAction[] = []
    for (const a of actions) {
      const { action, error } = uiToAction(a)
      if (error) return { error }
      if (action) serialized.push(action)
    }
    // re_enrich columns must be within scope
    const scopeColIds = new Set(scopedColumns.map((c) => c.id))
    for (const a of actions) {
      if (a.type === "re_enrich") {
        for (const cid of a.columnIds) {
          if (!scopeColIds.has(cid))
            return {
              error: "A re-enrich column is no longer in the scoped workbooks.",
            }
        }
      }
    }
    const body: CreateTriggerRequest = {
      name: name.trim(),
      trigger_type: triggerType,
      trigger_config: triggerType === "on_schedule" ? { interval } : {},
      condition: condition.trim(),
      actions: serialized,
      scope_workbook_ids: scopeIds,
      stop_on_error: stopOnError,
      max_spend_usd_per_day: cap != null && !Number.isNaN(cap) ? cap : null,
      max_actions_per_day: maxActions.trim() === "" ? null : Number(maxActions),
    }
    return { body }
  }

  /** Persist (create or patch); resolves to the trigger id, or null on error. */
  function persist(): Promise<string | null> {
    const { body, error } = buildRequest()
    if (error) {
      toast.error(error)
      return Promise.resolve(null)
    }
    setConditionError(null)
    return new Promise((resolve) => {
      const onErr = (err: unknown) => {
        if (
          err &&
          typeof err === "object" &&
          "status" in err &&
          (err as { status: number }).status === 422 &&
          /condition/i.test(apiErrorMessage(err))
        ) {
          setConditionError(apiErrorMessage(err))
        }
        resolve(null)
      }
      if (savedId) {
        patch.mutate(
          { id: savedId, body: body as CreateTriggerRequest },
          {
            onSuccess: (t) => {
              setSavedId((t as Trigger).id)
              resolve((t as Trigger).id)
            },
            onError: onErr,
          },
        )
      } else {
        create.mutate(body as CreateTriggerRequest, {
          onSuccess: (t) => {
            setSavedId((t as Trigger).id)
            resolve((t as Trigger).id)
          },
          onError: onErr,
        })
      }
    })
  }

  async function handleSave() {
    const id = await persist()
    if (id) {
      toast.success("Rule saved")
      onSaved(id)
    }
  }

  async function handlePreview() {
    const id = await persist()
    if (!id) return
    preview.mutate(
      { id, body: { limit: 25 } },
      { onSuccess: (res) => setPreviewResult(res as PreviewResult) },
    )
  }

  async function handleOpenRun() {
    // ensure saved + a fresh preview for cost display
    const id = await persist()
    if (!id) return
    preview.mutate(
      { id, body: { limit: 25 } },
      { onSuccess: (res) => setPreviewResult(res as PreviewResult) },
    )
    setRunOpen(true)
  }

  function doRun(dryRun: boolean) {
    if (!savedId) return
    run.mutate(
      { id: savedId, body: { dry_run: dryRun } },
      {
        onSuccess: (h) => {
          toast.success(dryRun ? "Dry run queued" : "Run queued")
          setRunOpen(false)
          onRan(savedId, (h as { fire_key: string }).fire_key)
        },
      },
    )
  }

  const saving = create.isPending || patch.isPending
  const loadingEdit = !!editTriggerId && existing.isLoading

  if (editTriggerId && isFeatureDisabledError(existing.error)) {
    return <FeatureDisabledFromError error={existing.error} feature={FEATURE} />
  }

  const ready = !loadingEdit && !(editTriggerId && existing.isError)
  const limits = [
    cap != null && !Number.isNaN(cap) ? `${usd(cap)}/day` : "No spend limit",
    maxActions.trim() ? `${maxActions} actions/day` : null,
    stopOnError ? "stops on error" : "continues on error",
  ].filter(Boolean).join(" · ")

  return (
    <div className="workbench-page">
      <PageHeader
        title={editTriggerId ? "Edit rule" : "New rule"}
        back={{ label: "Back", onClick: onCancel }}
        actions={
          ready && (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="More"
                      title="More"
                    />
                  }
                >
                  <MoreHorizontal aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!canAdmin || saving || !workbooks.isSuccess}
                    onClick={handleOpenRun}
                  >
                    Save &amp; run…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Gate need="admin">
                <Button
                  disabled={saving || !workbooks.isSuccess}
                  onClick={handleSave}
                >
                  {saving ? "Saving…" : "Save"}
                </Button>
              </Gate>
            </>
          )
        }
      />
      <PageContent>
        {loadingEdit ? (
          <Loading rows={5} />
        ) : editTriggerId && existing.isError ? (
          <ErrorState error={existing.error} onRetry={() => existing.refetch()} />
        ) : (
          <div className="engage-form">
            <div className="engage-field">
              <Label htmlFor="rule-name">Name</Label>
              <Input
                id="rule-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Re-enrich new rows"
                className="max-w-md"
              />
            </div>

            <div className="engage-flow">
              {/* When */}
              <section>
                <h2>When</h2>
                <div className="engage-row">
                  <Select
                    value={triggerType}
                    onValueChange={(v) =>
                      setTriggerType((v ?? "on_row_added") as TriggerType)
                    }
                  >
                    <SelectTrigger aria-label="Trigger" className="w-[200px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(TRIGGER_TYPE_LABELS) as TriggerType[]).map(
                        (tt) => (
                          <SelectItem key={tt} value={tt}>
                            {TRIGGER_TYPE_LABELS[tt]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                  {triggerType === "on_schedule" && (
                    <Select
                      value={interval}
                      onValueChange={(v) => setIntervalVal(v ?? "daily")}
                    >
                      <SelectTrigger aria-label="Interval" className="w-[140px]">
                        <SelectValue placeholder="interval" />
                      </SelectTrigger>
                      <SelectContent>
                        {SCHEDULE_INTERVALS.map((iv) => (
                          <SelectItem key={iv} value={iv}>
                            {iv}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {triggerType === "on_signal" && (
                  <p className="engage-hint">
                    Signal rules require the Postgres lead store.
                  </p>
                )}
                <fieldset className="engage-field">
                  <legend className="engage-label mb-1.5">In workbooks</legend>
                  {workbooks.isLoading ? (
                    <Loading label="Loading workbooks…" />
                  ) : workbooks.isError ? (
                    <ErrorState error={workbooks.error} onRetry={() => workbooks.refetch()} />
                  ) : (workbooks.data?.workbooks ?? []).length === 0 ? (
                    <p className="engage-hint">
                      No workbooks. All in-scope rows match.
                    </p>
                  ) : (
                    <div className="engage-checks">
                      {(workbooks.data?.workbooks ?? []).map((wb) => {
                        const checked = scopeIds.includes(wb.id)
                        return (
                          <label key={wb.id}>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(c) =>
                                setScopeIds((prev) =>
                                  c
                                    ? [...prev, wb.id]
                                    : prev.filter((x) => x !== wb.id),
                                )
                              }
                            />
                            <span className="truncate">{wb.name}</span>
                          </label>
                        )
                      })}
                    </div>
                  )}
                </fieldset>
              </section>

              {/* If */}
              <section>
                <h2>If</h2>
                <div className="engage-field">
                  <Label htmlFor="rule-condition" className="sr-only">
                    Condition (optional)
                  </Label>
                  <div className="engage-row">
                    <Input
                      id="rule-condition"
                      value={condition}
                      onChange={(e) => {
                        setCondition(e.target.value)
                        setConditionError(null)
                      }}
                      placeholder="Every row, or {score} >= 80"
                      className="engage-grow"
                      aria-invalid={!!conditionError}
                      aria-describedby="rule-condition-hint"
                    />
                    <ConditionFieldPicker
                      fields={scopedColumns}
                      onInsert={(token) =>
                        setCondition((c) => (c ? `${c} ${token}` : token))
                      }
                    />
                  </div>
                  <p id="rule-condition-hint" className="engage-hint" data-focus>
                    Operators: {CONDITION_OPERATORS}
                  </p>
                  {conditionError && (
                    <p className="text-xs text-destructive">{conditionError}</p>
                  )}
                </div>
              </section>

              {/* Then */}
              <section>
                <h2>Then</h2>
                <div className="engage-actions-list">
                  {actions.map((a, i) => (
                    <ActionRow
                      key={i}
                      index={i}
                      total={actions.length}
                      label={
                        <>
                          {ACTION_TYPE_LABELS[a.type] ?? a.type}
                          {a.readOnly && (
                            <Badge variant="outline" className="ml-2 text-xs">
                              legacy · read-only
                            </Badge>
                          )}
                        </>
                      }
                      onMoveUp={() => setActions((prev) => move(prev, i, i - 1))}
                      onMoveDown={() => setActions((prev) => move(prev, i, i + 1))}
                      onRemove={() =>
                        setActions((prev) => prev.filter((_, j) => j !== i))
                      }
                    >
                      <ActionConfigForm
                        action={a}
                        scopedColumns={scopedColumns}
                        onChange={(next) =>
                          setActions((prev) =>
                            prev.map((x, j) => (j === i ? next : x)),
                          )
                        }
                      />
                    </ActionRow>
                  ))}
                </div>
                <div>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button type="button" variant="outline" />}
                    >
                      <Plus /> Add action
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {addActionTypes.map((at) => (
                        <DropdownMenuItem
                          key={at}
                          onClick={() =>
                            setActions((prev) => [...prev, emptyAction(at)])
                          }
                        >
                          {ACTION_TYPE_LABELS[at]}
                        </DropdownMenuItem>
                      ))}
                      {!allowLegacy && (
                        <p className="max-w-56 px-2 py-1 text-xs text-muted-foreground">
                          Legacy email and sequence actions are disabled.
                        </p>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </section>
            </div>

            {/* Limits: the only advanced options */}
            <Disclosure label="Limits" summary={limits}>
              <div className="engage-grid">
                <div className="engage-field">
                  <Label htmlFor="cap-spend">Spend per day ($)</Label>
                  <Input
                    id="cap-spend"
                    type="number"
                    min="0"
                    step="0.01"
                    value={maxSpend}
                    onChange={(e) => setMaxSpend(e.target.value)}
                    placeholder="No limit"
                  />
                </div>
                <div className="engage-field">
                  <Label htmlFor="cap-actions">Actions per day</Label>
                  <Input
                    id="cap-actions"
                    type="number"
                    min="0"
                    step="1"
                    value={maxActions}
                    onChange={(e) => setMaxActions(e.target.value)}
                    placeholder="No limit"
                  />
                </div>
                <label className="engage-row engage-wide text-sm">
                  <Switch
                    id="cap-stop"
                    checked={stopOnError}
                    onCheckedChange={(c) => setStopOnError(c)}
                  />
                  Stop on error
                </label>
              </div>
            </Disclosure>

            {/* Preview: what it would match and cost, before anything runs */}
            <div className="engage-row">
              <Button
                type="button"
                variant="outline"
                disabled={preview.isPending || saving || !workbooks.isSuccess}
                onClick={handlePreview}
              >
                {preview.isPending ? "Previewing…" : "Dry-run preview"}
              </Button>
            </div>
            {previewResult && (
              <PreviewPanel result={previewResult} cap={cap} overCap={overCap} />
            )}
          </div>
        )}
      </PageContent>

      <RunConfirmDialog
        open={runOpen}
        onOpenChange={setRunOpen}
        preview={previewResult}
        cap={cap}
        overCap={overCap}
        pending={run.isPending}
        canAdmin={canAdmin}
        onConfirm={doRun}
      />
    </div>
  )
}

// ── Per-action config sub-form ──────────────────────────────────────────────

function ActionConfigForm({
  action,
  scopedColumns,
  onChange,
}: {
  action: UIAction
  scopedColumns: { id: string; name: string }[]
  onChange: (next: UIAction) => void
}) {
  if (action.readOnly) {
    return (
      <p className="engage-hint">
        Enable legacy outreach to edit this action.
      </p>
    )
  }

  if (action.type === "re_enrich") {
    return (
      <div className="engage-field">
        <span className="engage-hint">Columns to enrich</span>
        {scopedColumns.length === 0 ? (
          <p className="engage-hint">Select workbooks first.</p>
        ) : (
          <div className="engage-checks">
            {scopedColumns.map((col) => {
              const checked = action.columnIds.includes(col.id)
              return (
                <label key={col.id}>
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(c) =>
                      onChange({
                        ...action,
                        columnIds: c
                          ? [...action.columnIds, col.id]
                          : action.columnIds.filter((x) => x !== col.id),
                      })
                    }
                  />
                  {col.name}
                </label>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  if (action.type === "push_crm") {
    return (
      <div className="engage-field">
        <div className="engage-row">
          <Select
            value={action.crmType}
            onValueChange={(v) =>
              onChange({ ...action, crmType: v ?? "hubspot" })
            }
          >
            <SelectTrigger aria-label="CRM" className="w-[150px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CRM_TYPES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <span className="engage-hint">CRM field ← column or token</span>
        {action.crmFields.map((row, ri) => (
          <div key={ri} className="engage-row flex-nowrap">
            <Input
              aria-label={`CRM field ${ri + 1}`}
              value={row.k}
              onChange={(e) =>
                onChange({
                  ...action,
                  crmFields: action.crmFields.map((r, j) =>
                    j === ri ? { ...r, k: e.target.value } : r,
                  ),
                })
              }
              placeholder="crm_field"
              className="min-w-0 flex-1"
            />
            <span className="engage-muted">←</span>
            <Input
              aria-label={`Source field ${ri + 1}`}
              value={row.v}
              onChange={(e) =>
                onChange({
                  ...action,
                  crmFields: action.crmFields.map((r, j) =>
                    j === ri ? { ...r, v: e.target.value } : r,
                  ),
                })
              }
              placeholder="{email}"
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Remove field mapping"
              onClick={() =>
                onChange({
                  ...action,
                  crmFields: action.crmFields.filter((_, j) => j !== ri),
                })
              }
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              onChange({
                ...action,
                crmFields: [...action.crmFields, { k: "", v: "" }],
              })
            }
          >
            <Plus /> Add mapping
          </Button>
        </div>
      </div>
    )
  }

  // webhook
  return (
    <div className="engage-field">
      <div className="engage-row flex-nowrap">
        <Select
          value={action.webhookMethod}
          onValueChange={(v) =>
            onChange({ ...action, webhookMethod: v ?? "POST" })
          }
        >
          <SelectTrigger aria-label="Webhook method" className="w-[96px] shrink-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WEBHOOK_METHODS.map((m) => (
              <SelectItem key={m} value={m}>
                {m}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          aria-label="Webhook URL"
          value={action.webhookUrl}
          onChange={(e) => onChange({ ...action, webhookUrl: e.target.value })}
          placeholder="https://example.com/hook"
          className="min-w-0 flex-1"
        />
      </div>
      <Textarea
        aria-label="Webhook body"
        value={action.webhookBody}
        onChange={(e) => onChange({ ...action, webhookBody: e.target.value })}
        placeholder="JSON body (optional)"
        className="min-h-16 font-mono text-xs"
      />
      <Input
        aria-label="Header secret reference"
        value={action.webhookSecretRef}
        onChange={(e) =>
          onChange({ ...action, webhookSecretRef: e.target.value })
        }
        placeholder="Header secret reference, e.g. my_webhook_secret"
        className="max-w-sm"
      />
      <p className="engage-hint">Reference only. Never paste a secret.</p>
    </div>
  )
}

// ── Preview panel ───────────────────────────────────────────────────────────

function PreviewPanel({
  result,
  cap,
  overCap,
}: {
  result: PreviewResult
  cap: number | null
  overCap: boolean
}) {
  return (
    <section aria-label="Dry-run preview" className="engage-section">
      <SectionHeading
        title="Dry-run preview"
        action={<span className="engage-muted text-sm">{result.matched} matched</span>}
      />
      <p className="flex flex-wrap items-baseline gap-2 text-sm">
        <span className="engage-muted">Projected total</span>
        <span
          className={`text-base font-semibold ${overCap ? "text-destructive" : ""}`}
        >
          {usd(result.projected_total_usd)}
        </span>
        {overCap && cap != null && (
          <Badge variant="destructive" className="text-xs">
            over daily cap ({usd(cap)})
          </Badge>
        )}
      </p>
      {result.sample.length > 0 && (
        <List label="Sample rows">
          {result.sample.slice(0, 10).map((row) => (
            <ListRow
              key={row.row_id}
              title={`Row ${row.row_id}`}
              detail={
                row.actions.length === 0
                  ? "No actions"
                  : row.actions
                      .map((a) => `${ACTION_TYPE_LABELS[a.type] ?? a.type} ${usd(a.would_charge_usd)}`)
                      .join(" · ")
              }
              meta={
                <BoolMark
                  value={row.condition_pass}
                  label={row.condition_pass ? "Condition passed" : "Condition failed"}
                />
              }
            />
          ))}
        </List>
      )}
    </section>
  )
}

// ── Run confirm dialog ──────────────────────────────────────────────────────

function RunConfirmDialog({
  open,
  onOpenChange,
  preview,
  cap,
  overCap,
  pending,
  canAdmin,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  preview: PreviewResult | null
  cap: number | null
  overCap: boolean
  pending: boolean
  canAdmin: boolean
  onConfirm: (dryRun: boolean) => void
}) {
  const [dryRun, setDryRun] = useState(true)
  const [understood, setUnderstood] = useState(false)

  // reset when (re)opened
  useEffect(() => {
    if (open) {
      setDryRun(true)
      setUnderstood(false)
    }
  }, [open])

  const needAck = !dryRun && overCap
  const confirmDisabled = !canAdmin || (needAck && !understood)

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Run rule"
      description="Rule saved."
      confirmLabel={dryRun ? "Start dry run" : "Run for real"}
      destructive={!dryRun}
      confirmDisabled={confirmDisabled}
      pending={pending}
      onConfirm={() => onConfirm(dryRun)}
    >
      <div className="flex flex-col gap-3 text-sm">
        {preview ? (
          <div className="flex items-baseline gap-2">
            <span className="text-xs text-muted-foreground">
              Projected total
            </span>
            <span
              className={`font-semibold ${overCap ? "text-destructive" : ""}`}
            >
              {usd(preview.projected_total_usd)}
            </span>
            <span className="text-xs text-muted-foreground">
              · {preview.matched} matched
            </span>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Preview to estimate costs.
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={dryRun} onCheckedChange={(c) => setDryRun(c)} />
          Dry run (no charges, no side effects)
        </label>
        {needAck && cap != null && preview && (
          <label className="flex items-start gap-2 rounded-md border border-destructive/40 p-2 text-xs">
            <Checkbox
              checked={understood}
              onCheckedChange={(c) => setUnderstood(!!c)}
            />
            <span>
              Projected {usd(preview.projected_total_usd)} exceeds the daily cap
              of {usd(cap)}. I understand and want to run for real.
            </span>
          </label>
        )}
        {!canAdmin && (
          <p className="text-xs text-destructive">
            Only workspace admins can run rules.
          </p>
        )}
      </div>
    </ConfirmDialog>
  )
}

// ════════════════════════════════ Detail ═══════════════════════════════════

/** "on_row_added" → "Row added"; manual and schedule runs read the same way. */
function fireLabel(source: string): string {
  const text = source.replace(/^on_/, "").replace(/_/g, " ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Status by exception: a run that finished well needs no label. */
function RunStatus({ status }: { status: string }) {
  if (status === "failed") return <StatusBadge tone="danger">Failed</StatusBadge>
  if (isRunActive(status)) return <StatusBadge tone="accent" dot>{status === "queued" ? "Queued" : "Running"}</StatusBadge>
  if (status === "skipped") return <StatusBadge>Skipped</StatusBadge>
  return null
}

function TriggerDetail({
  triggerId,
  pendingFireKey,
  onBack,
  onEdit,
  onOpenRun,
}: {
  triggerId: string
  pendingFireKey?: string
  onBack: () => void
  onEdit: () => void
  onOpenRun: (runId: string) => void
}) {
  const trigger = useTrigger(triggerId)
  const runs = useRuns(triggerId)
  const workbooks = useWorkbooks()
  const pause = usePauseTrigger()
  const resume = useResumeTrigger()
  const { allowed: canAdmin } = useCanRole("admin")
  const [autoOpened, setAutoOpened] = useState(false)

  // Save & Run → match the new TriggerRun by fire_key, then open it.
  useEffect(() => {
    if (!pendingFireKey || autoOpened || !runs.data) return
    const match = runs.data.find((r) => r.fire_key === pendingFireKey)
    if (match) {
      setAutoOpened(true)
      onOpenRun(match.id)
    }
  }, [pendingFireKey, autoOpened, runs.data, onOpenRun])

  if (isFeatureDisabledError(trigger.error)) {
    return <FeatureDisabledFromError error={trigger.error} feature={FEATURE} />
  }

  const t = trigger.data

  // Synthetic pending row while the run materializes.
  const runList: TriggerRun[] = runs.data ?? []
  const showPending =
    !!pendingFireKey && !runList.some((r) => r.fire_key === pendingFireKey)
  const scoped = t
    ? t.scope_workbook_ids.map(
        (id) => workbooks.data?.workbooks.find((w) => w.id === id)?.name,
      )
    : []

  return (
    <div className="workbench-page">
      <PageHeader
        title={t?.name ?? "Rule"}
        back={{ label: "Back", onClick: onBack }}
        meta={t && !t.enabled && <StatusBadge>Paused</StatusBadge>}
        actions={
          t && (
            <>
              <Gate need="admin">
                {t.enabled ? (
                  <Button
                    variant="ghost"
                    disabled={pause.isPending}
                    onClick={() => pause.mutate(triggerId)}
                  >
                    Pause
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    disabled={resume.isPending}
                    onClick={() => resume.mutate(triggerId)}
                  >
                    Enable
                  </Button>
                )}
              </Gate>
              <Gate need="admin">
                <Button variant="outline" onClick={onEdit}>
                  Edit
                </Button>
              </Gate>
            </>
          )
        }
      />
      <PageContent>
        {trigger.isLoading ? (
          <Loading rows={4} />
        ) : trigger.isError ? (
          <ErrorState error={trigger.error} onRetry={() => trigger.refetch()} />
        ) : !t ? null : (
          <>
            {/* The rule, read as when / if / then */}
            <dl className="engage-facts">
              <dt>When</dt>
              <dd>
                {TRIGGER_TYPE_LABELS[t.trigger_type] ?? t.trigger_type}
                {typeof t.trigger_config?.interval === "string" && ` · ${t.trigger_config.interval}`}
                {t.scope_workbook_ids.length > 0 &&
                  ` · in ${scoped.map((n, i) => n ?? `workbook ${i + 1}`).join(", ")}`}
              </dd>
              <dt>If</dt>
              <dd>{t.condition || "Every row"}</dd>
              <dt>Then</dt>
              <dd>
                {t.actions.map((a, i) => (
                  <div key={i}>
                    {i + 1}. {ACTION_TYPE_LABELS[a.type] ?? a.type}
                  </div>
                ))}
              </dd>
              <dt>Limits</dt>
              <dd>
                {t.max_spend_usd_per_day != null
                  ? `${usd(t.max_spend_usd_per_day)}/day`
                  : "No spend limit"}
                {t.max_actions_per_day != null && ` · ${t.max_actions_per_day} actions/day`}
                {` · ${t.stop_on_error ? "stops on error" : "continues on error"}`}
              </dd>
            </dl>

            {/* Runs */}
            <section aria-label="Runs" className="engage-section">
              <SectionHeading title="Runs" />
              {runs.isLoading ? (
                <Loading rows={3} />
              ) : runs.isError ? (
                <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
              ) : runList.length === 0 && !showPending ? (
                <ViewState
                  title="No runs yet"
                  description={canAdmin ? "Test via Edit → Save & run." : undefined}
                />
              ) : (
                <List label="Runs">
                  {showPending && (
                    <ListRow
                      title="Starting…"
                      meta={<StatusBadge tone="accent" dot>Queued</StatusBadge>}
                    />
                  )}
                  {runList.map((r) => (
                    <ListRow
                      key={r.id}
                      title={fireLabel(r.fire_source)}
                      detail={`${r.matched_rows} matched · ${usd(r.total_charged_usd)}`}
                      meta={
                        <>
                          <RunStatus status={r.status} />
                          <span>{relativeTime(r.started_at ?? r.finished_at)}</span>
                        </>
                      }
                      onClick={() => onOpenRun(r.id)}
                    />
                  ))}
                </List>
              )}
            </section>
          </>
        )}
      </PageContent>
    </div>
  )
}

// ════════════════════════════════ Run view ═════════════════════════════════

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }) {
  const run = useRun(runId)

  if (isFeatureDisabledError(run.error)) {
    return <FeatureDisabledFromError error={run.error} feature={FEATURE} />
  }

  const r = run.data
  const when = r ? relativeTime(r.started_at ?? r.finished_at) : "—"

  return (
    <div className="workbench-page">
      <PageHeader
        title={r && when !== "—" ? `Run ${when}` : "Run"}
        back={{ label: "Back", onClick: onBack }}
        meta={r && <RunStatus status={r.status} />}
      />
      <PageContent>
        {run.isLoading ? (
          <Loading rows={4} />
        ) : run.isError ? (
          <ErrorState error={run.error} onRetry={() => run.refetch()} />
        ) : !r ? null : (
          <>
            <Stats
              items={[
                { label: "Matched", value: r.matched_rows },
                { label: "Succeeded", value: r.actions_succeeded },
                ...(r.actions_skipped > 0 ? [{ label: "Skipped", value: r.actions_skipped }] : []),
                ...(r.actions_failed > 0 ? [{ label: "Failed", value: r.actions_failed }] : []),
                { label: "Charged", value: usd(r.total_charged_usd) },
              ]}
            />
            {r.error && (
              <p role="alert" className="engage-callout" data-tone="danger">
                <span>{r.error}</span>
              </p>
            )}

            {/* Action results */}
            <section aria-label="Action results" className="engage-section">
              <SectionHeading title="Results" />
              {r.action_results.length === 0 ? (
                <ViewState
                  title={isRunActive(r.status) ? "Waiting for results…" : "No results"}
                />
              ) : (
                <List label="Action results">
                  {r.action_results.map((ar) => (
                    <ListRow
                      key={ar.id}
                      title={`${ar.action_index + 1}. ${ACTION_TYPE_LABELS[ar.action_type] ?? ar.action_type}`}
                      detail={ar.error || ar.skip_reason || ar.result_summary || undefined}
                      meta={
                        <>
                          {ar.status === "failed" ? (
                            <StatusBadge tone="danger">Failed</StatusBadge>
                          ) : ar.status === "skipped" ? (
                            <StatusBadge>Skipped</StatusBadge>
                          ) : null}
                          <span>{usd(ar.charged_usd)}</span>
                        </>
                      }
                    />
                  ))}
                </List>
              )}
            </section>
          </>
        )}
      </PageContent>
    </div>
  )
}
