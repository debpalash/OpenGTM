import "./outreach-composer.css"
import { copyText } from "@/lib/insecure-context"
// Sequences (Outreach) — rewired onto the scaffold React Query hooks (spec §1.1).
//
// Replaces the old raw-fetch page. Key fixes vs the prior code:
//  - CREATE posts the FULL CreateSequenceRequest (name/description/consent_basis/
//    steps/daily_limit/send_window_start/end/tz), not just {name, steps}.
//  - ENROLL sends EnrollLeadsRequest{lead_ids, consent_source} via the LeadPicker.
//  - /execute result is read as {enqueued:n} (not data.results.sent).
//  - Admin-only mutations (create/start/pause/execute/delete/suppression) are
//    gated with <Gate>/useCanRole; members can view + enroll only (member banner).
//  - Stats grid covers every per-status key; detail has Steps | Sends log |
//    Suppressions tabs; auto-paused banner + Resume; 400/403 detail surfaced.

import { SectionDisclosure } from "@/components/section-disclosure"
import { PageHeader } from "@/design-system/patterns/workbench"
import { useMemo, useState } from "react"
import { getActiveWorkspace } from "@/lib/auth"
import { useAuth } from "@/lib/auth-context"
import { draftScope, draftStore, useConnectivity } from "@/lib/offline"
import { emailParagraph, plainDraftBody, type LocalDraft } from "@/lib/offline/outreach-drafts"
import { refreshedLabel } from "@/lib/offline/query-persistence"
import { SequenceDraftEditor } from "@/features/outreach/sequence-draft-editor"
import { deliveryError, MAX_DAILY_LIMIT, MAX_DELAY_HOURS, MAX_STEPS, stepError } from "@/features/outreach/sequence-validation"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { fetchSharedRecord } from "@/lib/records"
import { factText, safeExternalURL } from "@/features/records/collection/facts"
import { useLeaveConfirmation, useLeaveGuard } from "@/features/navigation/leave-guard-provider"
import { toast } from "@/lib/notify"
import {
  Send, Plus, Play, Pause, Trash2, MoreHorizontal, Clock,
  Mail, Users, Loader2, ChevronRight, Zap,
  XCircle, Timer, CheckCircle2, AlertCircle, AlertTriangle,
  Settings as SettingsIcon, Info, Ban, FileText, ShieldCheck, Copy,
  ExternalLink,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { StatusDot } from "@/components/status-dot"
import { Loading, Empty, ErrorState } from "@/components/states"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { LeadPicker } from "@/components/lead-picker"
import { Gate, useCanRole } from "@/components/gate"
import {
  useGroundedDraft, useGroundedDrafts,
  useSequences, useSequence, useSequenceSends, useSuppressions, useSmtpStatus,
  useCreateSequence, useDeleteSequence, useStartSequence, usePauseSequence,
  useUpdateSequence, useEnrollLeads, useExecuteSequence,
  useAddSuppression, useRemoveSuppression, useRole,
} from "@/lib/automation-hooks"
import type {
  DraftEvidenceSource, Sequence, SeqStep, SeqStats, Suppression,
} from "@/lib/api"
import { ApiError } from "@/lib/api"

const OFFLINE_ACTIONS = "Activating, sending and enrolling need a connection."
const publicDemo = import.meta.env.VITE_PUBLIC_DEMO === "true"

/** The device's unsaved-draft scope for the signed-in account and workspace. */
function useDraftScope() {
  const { user, activeWorkspaceId } = useAuth()
  return useMemo(() => draftScope(user?.id ?? "", activeWorkspaceId ?? ""), [user?.id, activeWorkspaceId])
}

// Consent options (spec §4): consent_basis on the sequence, consent_source on enroll.
const CONSENT_BASES = ["existing_customer", "opt_in", "event", "legitimate_interest", "other"]
const CONSENT_SOURCES = ["existing_customer", "opt_in", "event", "other"]

function fmtConsent(v: string) {
  return v.replace(/_/g, " ")
}

// ── Page ──────────────────────────────────────────────────────────────────

type AccountBrief = {
  workspace: string; name: string; draft: string; source: string
  companyId?: string; savedDraft?: boolean; checkedAt?: string
}

export default function OutreachPage() {
  const location = useLocation()
  const candidate = publicDemo ? undefined : location.state?.brief as AccountBrief | undefined
  const [brief,setBrief] = useState(() => candidate?.workspace === getActiveWorkspace() && typeof candidate?.draft === "string" && typeof candidate.name === "string" ? candidate : undefined)
  const [view, setView] = useState<"list" | "create" | "detail">(brief ? "create" : "list")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const draftId = publicDemo ? null : searchParams.get("draft")
  const companyId = searchParams.get("company")
  const workspace = getActiveWorkspace()

  const sequences = useSequences()
  const { isOwner, canAdmin: confirmedAdmin, isLoading: roleLoading } = useRole()
  const { allowed: canAdmin } = useCanRole("admin")
  const { online } = useConnectivity()

  const rows = sequences.data?.sequences ?? []
  const readOnly = publicDemo && !!sequences.data && "saves_remaining" in sequences.data && sequences.data.saves_remaining === 0
  const full = publicDemo && rows.length >= 5
  const limitMessage = readOnly ? "All 25 saves used. You can still read your drafts." : "Five drafts saved. Open a draft to edit it."

  const openDetail = (id: string) => {
    setSelectedId(id)
    setView("detail")
  }

  const openDraft = (id: string) => {
    setView("list")
    setSelectedId(null)
    setSearchParams({ draft: id })
  }

  if (companyId && !draftId) {
    const back = () => setSearchParams({}, { replace: true })
    const sameWorkspace = !!workspace && workspace === searchParams.get("workspace")
    return <div className="flex flex-col">
      <PageHeader title="Draft outreach" />
      <div className="account-draft-workspace">
        {full || readOnly ? <div className="space-y-2">
          <p>{limitMessage}</p>
          <Button variant="outline" onClick={back}>Back to outreach</Button>
        </div> : sameWorkspace && roleLoading ? <Loading rows={2} />
          : sameWorkspace && confirmedAdmin ? <CompanySequenceCreator key={workspace + ":" + companyId} workspace={workspace} id={companyId}
            onCancel={back} onCreated={id => { back(); openDetail(id) }} />
          : <div className="space-y-2"><p role="alert">{sameWorkspace
            ? "Only workspace administrators can create sequences."
            : "Open this company in its original workspace."}</p>
            <Button variant="outline" onClick={back}>Back to outreach</Button></div>}
      </div>
    </div>
  }

  return (
    <div className="flex flex-col">
      <PageHeader
        title="Outreach"
        actions={
          <>
          {!publicDemo && !draftId && view === "list" && <SmtpIndicator />}
          {!draftId && view === "list" && rows.length > 0 && !full && !readOnly && (
            <Gate need="admin">
              <Button
                variant="outline"
                disabled={!online}
                title={online ? undefined : "Reconnect to create a sequence."}
                onClick={() => { setBrief(undefined); setView("create") }}
              >
                <Plus /> New sequence
              </Button>
            </Gate>
          )}
          </>
        }
      />
      <div className="flex flex-col gap-3 p-4">
      {/* Member banner — enroll-yes / activate-no asymmetry (spec §6) */}
      {!draftId && !roleLoading && !canAdmin && !isOwner && (
        <div className="flex items-start gap-2 rounded-md border border-sky-400/20 bg-sky-400/5 px-3 py-2 text-xs text-sky-700 dark:text-sky-300">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>You can enroll leads. Admins activate and send.</span>
        </div>
      )}

      {draftId ? (
        <GroundedDraftDetail
          id={draftId}
          onBack={() => setSearchParams({}, { replace: true })}
        />
      ) : view === "list" ? (
        <div className="space-y-4">
          {publicDemo ? <p className="text-sm text-muted-foreground">
            {full || readOnly ? limitMessage : "Save up to five drafts for this session."} No recipients or sending.
          </p> : <GroundedDraftList onOpen={openDraft} />}
          <section aria-labelledby="sequences-heading" className="space-y-3">
            <h2 id="sequences-heading" className={rows.length ? "text-sm font-medium" : "sr-only"}>
              Sequences{rows.length > 0 && <span className="ml-2 text-muted-foreground">{rows.length}</span>}
            </h2>
            <SequenceList
              rows={rows}
              unavailable={!online && !sequences.data}
              isLoading={sequences.isLoading}
              isError={sequences.isError}
              error={sequences.error}
              onRetry={() => sequences.refetch()}
              onOpen={openDetail}
              onCreate={() => { setBrief(undefined); setView("create") }}
            />
          </section>
        </div>
      ) : null}

      {!draftId && view === "create" && confirmedAdmin && (
        <SequenceCreator
          brief={brief}
          onCreated={(id) => openDetail(id)}
          onCancel={() => setView("list")}
        />
      )}

      {!draftId && view === "detail" && selectedId && (
        <SequenceDetailView
          id={selectedId}
          readOnly={readOnly}
          onBack={() => {
            setView("list")
            setSelectedId(null)
          }}
        />
      )}
      </div>
    </div>
  )
}

function SmtpIndicator() {
  const { data } = useSmtpStatus()
  if (!data) return null
  return data.configured ? (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0 text-[var(--gtm-success)]" />
      <span className="truncate">{data.email || "SMTP ready"}</span>
    </span>
  ) : (
    <Link className="flex items-center gap-1.5 rounded-md py-2 text-xs text-[var(--gtm-warning)] hover:underline pointer-coarse:min-h-11" to="/settings?tab=email">
      <AlertCircle aria-hidden="true" className="size-3.5" />
      Set up SMTP
    </Link>
  )
}

// ── Grounded drafts ──────────────────────────────────────────────────────

function GroundedDraftList({ onOpen }: { onOpen: (id: string) => void }) {
  const drafts = useGroundedDrafts()
  if (drafts.isLoading) return <Loading rows={2} />
  if (drafts.isError) {
    return <ErrorState error={drafts.error} onRetry={() => drafts.refetch()} />
  }
  const rows = drafts.data?.drafts ?? []
  if (rows.length === 0) return null

  return (
    <section aria-labelledby="grounded-drafts-heading" className="space-y-3">
      <h2 id="grounded-drafts-heading" className="text-sm font-medium">Drafts <span className="ml-1 text-muted-foreground">{rows.length}</span></h2>
      <div className="divide-y divide-border">
        {rows.map((draft) => (
          <button
            key={draft.id}
            type="button"
            onClick={() => onOpen(draft.id)}
            className="flex w-full cursor-pointer items-center gap-3 px-2 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <FileText aria-hidden="true" className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-medium">{draft.subject}</span>
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {draft.person_name} · {draft.to_email}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    </section>
  )
}

function GroundedDraftDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const draft = useGroundedDraft(id)
  const [copied, setCopied] = useState(false)

  if (draft.isLoading) return <Loading rows={4} />
  if (draft.isError) {
    return <ErrorState error={draft.error} onRetry={() => draft.refetch()} />
  }
  if (!draft.data) return null

  const row = draft.data
  const personalized = (row.sentence_evidence ?? []).filter((item) => item.personalized)
  const sources = uniqueEvidence(personalized.flatMap((item) => item.evidence))
  const created = row.created_at ? new Date(row.created_at).toLocaleString() : "Unknown"

  const copyDraft = async () => {
    try {
      if (!await copyText(`Subject: ${row.subject}\n\n${row.body_text}`)) return toast.error("Could not copy the draft")
      setCopied(true)
      toast.success("Draft copied")
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Could not copy the draft")
    }
  }

  return (
    <article className="max-w-4xl space-y-3" aria-labelledby="draft-subject">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <Button variant="ghost" size="sm" onClick={onBack} className="h-8 px-2 text-xs">
            ← Back to outreach
          </Button>
          <div>
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <Badge variant="secondary">Unsent draft</Badge>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <ShieldCheck aria-hidden="true" className="size-3.5" />
                {row.contact_status === "verified" ? "Verified address" : "Risky address approved"}
              </span>
            </div>
            <h2 id="draft-subject" className="text-lg font-semibold leading-snug">{row.subject}</h2>
            <p className="mt-1 text-xs text-muted-foreground">Saved {created}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={copyDraft} className="gap-1.5">
          <Copy aria-hidden="true" className="size-3.5" />
          {copied ? "Copied" : "Copy draft"}
        </Button>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(260px,0.65fr)]">
        <Card>
          <CardHeader className="space-y-2 pb-3">
            <div className="grid gap-2 text-xs sm:grid-cols-[72px_1fr]">
              <span className="text-muted-foreground">To</span>
              <span className="min-w-0 break-words font-medium">{row.person_name} &lt;{row.to_email}&gt;</span>
              <span className="text-muted-foreground">Role</span>
              <span>{row.title ? row.title + " at " : ""}{row.company}</span>
            </div>
          </CardHeader>
          <Separator />
          <CardContent className="pt-4">
            <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6 text-foreground">
              {row.body_text}
            </pre>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ShieldCheck aria-hidden="true" className="size-4 text-primary" /> Evidence check
            </CardTitle>
            <p className="text-xs leading-5 text-muted-foreground">
              {personalized.length} personalized {personalized.length === 1 ? "line" : "lines"} · {sources.length} {sources.length === 1 ? "source" : "sources"}
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {personalized.map((item) => (
              <div key={item.sentence_id} className="rounded-md border p-3">
                <p className="text-xs leading-5">{item.text}</p>
                <p className="mt-2 font-mono text-xs text-muted-foreground">
                  {item.claim_ids.join(" · ")}
                </p>
              </div>
            ))}
            <Separator />
            <div className="space-y-2">
              {sources.map((source) => (
                <a
                  key={source.source_url}
                  href={source.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-md border p-3 transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex items-start justify-between gap-2 text-xs font-medium">
                    <span>{source.label || "Public evidence"}</span>
                    <ExternalLink aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                  </span>
                  <span className="mt-1 block break-words text-xs leading-4 text-muted-foreground">
                    Observed {new Date(source.observed_at).toLocaleString()} · {Math.round(source.confidence * 100)}% confidence
                  </span>
                </a>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {(row.send_performed || row.generic_inbox || row.is_role_address) && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Safety check failed. Don’t use this draft until someone reviews the saved record.
        </div>
      )}
    </article>
  )
}

function uniqueEvidence(rows: DraftEvidenceSource[]): DraftEvidenceSource[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (seen.has(row.source_url)) return false
    seen.add(row.source_url)
    return true
  })
}

// ── List ──────────────────────────────────────────────────────────────────

function SequenceList({
  rows, unavailable, isLoading, isError, error, onRetry, onOpen, onCreate,
}: {
  rows: Sequence[]
  /** Offline and never loaded on this device: not the same as having none. */
  unavailable: boolean
  isLoading: boolean
  isError: boolean
  error: unknown
  onRetry: () => void
  onOpen: (id: string) => void
  onCreate: () => void
}) {
  const { allowed: canAdmin } = useCanRole("admin")
  const { online } = useConnectivity()
  const scope = useDraftScope()
  const unsaved = publicDemo ? null : new Set(draftStore.list(scope).map((draft) => draft.sequenceId))
  const [confirmDelete, setConfirmDelete] = useState<Sequence | null>(null)
  const del = useDeleteSequence({
    onSuccess: () => {
      toast.success("Sequence deleted")
      setConfirmDelete(null)
    },
  })

  if (isLoading) return <Loading rows={4} />
  if (isError) return <ErrorState error={error} onRetry={onRetry} />
  if (unavailable) {
    return <Empty icon={Mail} title="Reconnect to load sequences" />
  }
  if (rows.length === 0) {
    return (
      <Empty
        icon={Mail}
        title="No sequences yet"
        action={
          <Gate need="admin">
            <Button size="sm" onClick={onCreate} disabled={!online} className="gap-1">
              <Plus className="size-3.5" /> New sequence
            </Button>
          </Gate>
        }
      />
    )
  }

  return (
    <>
      <div className="divide-y divide-border">
        {rows.map((seq) => (
          <div key={seq.id} className="flex items-center gap-2 px-2 hover:bg-muted/40">
            <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-3 text-left" onClick={() => onOpen(seq.id)}>
              <span className="min-w-0 flex-1 basis-52 text-sm font-medium [overflow-wrap:anywhere]">{seq.name}</span>
              {unsaved?.has(seq.id) && <Badge variant="secondary" className="text-xs">Unsaved edits</Badge>}
              <span className="text-xs text-muted-foreground">
                {seq.steps.length} {seq.steps.length === 1 ? "step" : "steps"}
                {seq.consent_basis && " · " + fmtConsent(seq.consent_basis)}
              </span>
              {seq.auto_paused ? (
                <Badge variant="secondary" className="gap-1 text-xs text-[var(--gtm-warning)]">
                  <AlertTriangle className="size-3" /> Auto-paused
                </Badge>
              ) : <StatusDot status={seq.status} />}
            </button>
            {!publicDemo && <DropdownMenu>
              <DropdownMenuTrigger render={
                <Button variant="ghost" size="icon" aria-label={`Actions for ${seq.name}`} />
              }>
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onOpen(seq.id)}>View details</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive"
                  disabled={!canAdmin || !online}
                  onClick={() => setConfirmDelete(seq)}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(o) => !o && setConfirmDelete(null)}
        title="Delete sequence?"
        description={
          confirmDelete
            ? `Permanently delete “${confirmDelete.name}” and its enrollments?`
            : undefined
        }
        confirmLabel="Delete"
        destructive
        pending={del.isPending}
        onConfirm={() => confirmDelete && del.mutate(confirmDelete.id)}
      />
    </>
  )
}

// ── Creator ───────────────────────────────────────────────────────────────

function CompanySequenceCreator({ workspace, id, onCancel, onCreated }: {
  workspace: string; id: string; onCancel: () => void; onCreated: (id: string) => void
}) {
  const company = useQuery({
    queryKey: ["record-inspect", workspace, "company", id],
    queryFn: ({ signal }) => fetchSharedRecord("company", id, signal),
    retry: false
  })
  if (company.isLoading) return <Loading rows={3} />
  if (company.isError || !company.data) return <div className="space-y-2">
    <ErrorState error={company.error} onRetry={() => company.refetch()} />
    <Button variant="outline" onClick={onCancel}>Back to outreach</Button>
  </div>
  const fields = company.data.fields
  const companyName = factText(fields.name) || factText(fields.domain)
  const name = publicDemo ? companyName.replace(/\.(?=\w)/g, " ") : companyName
  const savedDraft = factText(fields.outreach_draft)
  const source = publicDemo ? "" : safeExternalURL(factText(savedDraft ? fields.research_source_url : fields.source_url)) || ""
  const brief = { workspace, companyId: id, name: name || "Company", savedDraft: !!savedDraft, source,
    checkedAt: savedDraft ? factText(fields.research_checked_at) : "",
    draft: savedDraft || `Hi {{name}},\n\nWho would be the right person${name ? " at " + name : " on your team"} for a short introduction?` }
  return <SequenceCreator brief={brief} onCreated={onCreated} onCancel={onCancel} />
}

function SequenceCreator({
  onCreated, onCancel: close, brief: initialBrief, existing,
}: {
  brief?: AccountBrief
  existing?: Sequence
  onCreated: (id: string) => void
  onCancel: () => void
}) {
  // Keep provenance paired with the text the operator started editing.
  const [brief] = useState(initialBrief)
  const [name, setName] = useState(existing?.name ?? (brief ? brief.name + " introduction" : ""))
  const [description, setDescription] = useState(brief?.companyId
    ? [`Company record: ${brief.name} (${brief.companyId})`, brief.source].filter(Boolean).join(" · ") : brief?.source || "")
  const [consentBasis, setConsentBasis] = useState(brief ? "" : "existing_customer")
  const [dailyLimit, setDailyLimit] = useState(brief ? "5" : "50")
  const [windowStart, setWindowStart] = useState("9")
  const [windowEnd, setWindowEnd] = useState("17")
  const [tz, setTz] = useState("UTC")
  const { online } = useConnectivity()
  const [steps, setSteps] = useState<SeqStep[]>(existing?.steps ?? [
    { step_number: 0, subject: brief ? "Introduction to " + brief.name : "", body_html: brief?.draft || "", delay_hours: 0 },
  ])

  const create = useCreateSequence({
    onSuccess: (data) => {
      const id = (data as { id: string }).id
      releaseDraft()
      toast.success(`Sequence "${name}" created`)
      onCreated(id)
    },
  })
  const update = useUpdateSequence({
    onSuccess: () => {
      releaseDraft()
      toast.success("Draft updated")
      close()
    },
  })
  const pending = create.isPending || update.isPending
  const revision = JSON.stringify([name, description, steps, consentBasis, dailyLimit, windowStart, windowEnd, tz])
  const [initialRevision] = useState(revision)
  const releaseDraft = useLeaveGuard({ dirty: initialRevision !== revision, busy: pending })
  const { request } = useLeaveConfirmation()
  const onCancel = async () => {
    if (await request("Discard draft changes")) {
      releaseDraft()
      close()
    }
  }

  const addStep = () =>
    setSteps([
      ...steps,
      {
        step_number: steps.length,
        subject: "",
        body_html: "",
        delay_hours: steps.length === 1 ? 72 : 168,
      },
    ])

  const updateStep = (idx: number, field: keyof SeqStep, value: string | number) => {
    setSteps((prev) =>
      prev.map((s, i) => (i === idx ? { ...s, [field]: value } : s)),
    )
  }

  const removeStep = (idx: number) => {
    if (steps.length <= 1) return
    setSteps((prev) =>
      prev.filter((_, i) => i !== idx).map((s, i) => ({ ...s, step_number: i, delay_hours: publicDemo && !i ? 0 : s.delay_hours })),
    )
  }

  const handleCreate = () => {
    if (brief && brief.workspace !== getActiveWorkspace()) return toast.error("Open the company in its original workspace")
    const error = stepError(steps) ?? deliveryError(dailyLimit, windowStart, windowEnd)
    if (error) return toast.error(error)
    if (!name.trim()) return toast.error("Enter a sequence name")
    if (publicDemo) {
      const body = { name: name.trim(), consent_basis: "", steps }
      if (existing) update.mutate({ id: existing.id, body })
      else create.mutate(body)
      return
    }
    if (!brief && !consentBasis) return toast.error("Choose a consent basis")
    create.mutate({
      name: name.trim(),
      description: description.trim(),
      consent_basis: consentBasis,
      steps: brief ? steps.map(step => ({
        ...step,
        body_html: emailParagraph(step.body_html)
      })) : steps,
      daily_limit: Number(dailyLimit),
      send_window_start: Number(windowStart),
      send_window_end: Number(windowEnd),
      send_window_tz: tz.trim() || "UTC",
    })
  }

  const messageEditor = (
    <div className="space-y-3">
      {steps.map((step, idx) => (
        <Card key={idx}>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-xs font-medium">
                <span className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                  {idx + 1}
                </span>
                {idx === 0 ? "First email" : `Follow-up ${idx}`}
              </CardTitle>
              <div className="flex items-center gap-2">
                {idx > 0 && (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Timer className="size-3" />
                    <Input
                      type="number"
                      min={0}
                      max={MAX_DELAY_HOURS}
                      aria-label={`Delay hours before step ${idx + 1}`}
                      value={step.delay_hours}
                      onChange={(e) =>
                        updateStep(idx, "delay_hours", Number(e.target.value))
                      }
                      className="h-6 w-14 text-center text-xs"
                    />
                    <span>hours later</span>
                  </div>
                )}
                {steps.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove step ${idx + 1}`}
                    onClick={() => removeStep(idx)}
                    className="size-6 p-0"
                  >
                    <Trash2 className="size-3 text-muted-foreground" />
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor={`step-subj-${idx}`} className="text-xs text-muted-foreground">
                Subject
              </Label>
              <Input
                id={`step-subj-${idx}`}
                maxLength={publicDemo ? 160 : undefined}
                placeholder="A question for {{company}}"
                value={step.subject}
                onChange={(e) => updateStep(idx, "subject", e.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`step-body-${idx}`} className="text-xs text-muted-foreground">
                Body
              </Label>
              <Textarea
                id={`step-body-${idx}`}
                maxLength={publicDemo ? 1900 : undefined}
                placeholder="Hi {{name}},"
                value={step.body_html}
                onChange={(e) => updateStep(idx, "body_html", e.target.value)}
                className={brief ? "account-draft-body" : "min-h-[100px] font-mono text-xs"}
              />
            </div>
          </CardContent>
        </Card>
      ))}

      {!publicDemo && <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer py-1">Personalization fields</summary>
        <code className="block py-1">{"{{company}} {{name}} {{city}} {{website}}"}</code>
      </details>}

      <Button
        variant="outline"
        size="sm"
        onClick={addStep}
        disabled={steps.length >= (publicDemo ? 5 : MAX_STEPS)}
        className="h-8 w-full gap-1 border-dashed text-xs"
      >
        <Plus className="size-3" /> Add follow-up
      </Button>
    </div>
  )

  const basics = (
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="seq-name" className="text-xs">Sequence name</Label>
          <Input
            id="seq-name"
            maxLength={publicDemo ? 120 : undefined}
            placeholder="SaaS founders"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="text-sm"
          />
        </div>
        {publicDemo ? <p className="self-end text-xs text-muted-foreground">
          Plain text only. No links, email addresses or HTML. Nothing will be sent.
        </p> : <div className="space-y-1.5">
          <Label htmlFor="seq-consent" className="text-xs">Consent basis</Label>
          <Select value={consentBasis} onValueChange={(v) => setConsentBasis(v ?? "")}>
            <SelectTrigger id="seq-consent" className="w-full">
              <SelectValue placeholder="Select…" />
            </SelectTrigger>
            <SelectContent>
              {CONSENT_BASES.map((c) => (
                <SelectItem key={c} value={c} className="text-xs capitalize">
                  {fmtConsent(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>}
      </div>
  )

  const delivery = (
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="seq-desc" className="text-xs">Description</Label>
          <Input
            id="seq-desc"
            placeholder="Optional internal note"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="seq-limit" className="text-xs">Daily limit</Label>
          <Input
            id="seq-limit"
            type="number"
            min={1}
            max={MAX_DAILY_LIMIT}
            value={dailyLimit}
            onChange={(e) => setDailyLimit(e.target.value)}
            className="h-8 text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="seq-ws" className="text-xs">Start hour</Label>
          <Input
            id="seq-ws"
            type="number"
            min={0}
            max={23}
            value={windowStart}
            onChange={(e) => setWindowStart(e.target.value)}
            className="h-8 text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="seq-we" className="text-xs">End hour</Label>
          <Input
            id="seq-we"
            type="number"
            min={1}
            max={23}
            value={windowEnd}
            onChange={(e) => setWindowEnd(e.target.value)}
            className="h-8 text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="seq-tz" className="text-xs">Timezone</Label>
          <Input
            id="seq-tz"
            placeholder="UTC"
            value={tz}
            onChange={(e) => setTz(e.target.value)}
            className="h-8 max-w-xs text-xs"
          />
        </div>
      </div>
  )

  return (
    <fieldset disabled={pending} className={brief ? "account-draft-composer min-w-0" : "mx-auto w-full min-w-0 max-w-2xl space-y-4"}>
      {!brief?.companyId && <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>← Back</Button>
        <h2 className="text-sm font-medium">{existing ? "Edit draft" : brief ? "Draft outreach" : "New sequence"}</h2>
      </div>}

      {brief?.companyId && <section aria-label="Draft source" className="account-draft-source">
        <Link className="account-draft-company" to={`/companies?record=${encodeURIComponent(brief.companyId)}`}>{brief.name}</Link>
        <div>
          <span>{brief.savedDraft ? "Saved brief" : "Template: general introduction"}</span>
          {brief.source && <a href={brief.source} target="_blank" rel="noopener noreferrer">
            {brief.savedDraft ? "Research source" : "Company source"}<ExternalLink aria-hidden="true" /></a>}
          {brief.checkedAt && <span>Checked {brief.checkedAt}</span>}
        </div>
      </section>}
      {(!brief || publicDemo) && basics}
      {messageEditor}
      {publicDemo ? null : brief ? <details className="account-draft-delivery">
        <summary>Sequence settings</summary>
        {basics}
        {delivery}
      </details> : (
        <SectionDisclosure label={
          <span className="flex min-w-0 flex-wrap gap-x-3">
            Delivery
            <span className="text-muted-foreground [overflow-wrap:anywhere]">
              {deliveryError(dailyLimit, windowStart, windowEnd)
                ? "Check delivery settings"
                : dailyLimit + "/day · " + windowStart + ":00–" + windowEnd + ":00 " + (tz.trim() || "UTC")}
            </span>
          </span>
        }>
          {delivery}
        </SectionDisclosure>
      )}

      <div className="flex items-center gap-2 pt-2">
        <Gate need="admin">
          <Button onClick={handleCreate} disabled={pending || !online || (!!existing && initialRevision === revision)} className="gap-1">
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Zap className="size-3.5" />
            )}
            {existing ? "Save changes" : brief || publicDemo ? "Save draft sequence" : "Create sequence"}
          </Button>
        </Gate>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      {!online && <p className="text-xs text-muted-foreground" role="status">Keep this page open. Reconnect to save.</p>}
      {brief && !publicDemo && <p className="text-xs text-muted-foreground">Saving won’t enroll leads or send email.</p>}
    </fieldset>
  )
}

// ── Detail ────────────────────────────────────────────────────────────────

const STAT_CARDS: { key: keyof SeqStats | "total"; label: string }[] = [
  { key: "total", label: "Enrolled" },
  { key: "pending", label: "Pending" },
  { key: "scheduled", label: "Scheduled" },
  { key: "sent", label: "Sent" },
  { key: "opened", label: "Opened" },
  { key: "replied", label: "Replied" },
  { key: "bounced", label: "Bounced" },
  { key: "failed", label: "Failed" },
  { key: "skipped", label: "Skipped" },
  { key: "suppressed", label: "Suppressed" },
  { key: "completed", label: "Completed" },
]

function SequenceDetailView({ id, onBack, readOnly }: { id: string; onBack: () => void; readOnly: boolean }) {
  const seqQuery = useSequence(id)
  const listed = useSequences().data?.sequences.find((row) => row.id === id)
  const { canAdmin } = useRole()
  const { online } = useConnectivity()
  const scope = useDraftScope()
  const [editing, setEditing] = useState<{ sequence: Sequence; restored: LocalDraft | null } | null>(null)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [consentSource, setConsentSource] = useState("existing_customer")

  // The shared hook onError already toasts apiErrorMessage(detail). For the
  // SMTP-not-configured 400 we additionally surface an inline Settings CTA
  // (the SmtpStartHint banner) — no second toast, to avoid double-toasting.
  const [startSmtpError, setStartSmtpError] = useState(false)
  const updateBasis = useUpdateSequence()
  const start = useStartSequence({
    onSuccess: () => {
      setStartSmtpError(false)
      toast.success("Sequence activated")
    },
    onError: (err) => {
      setStartSmtpError(err instanceof ApiError && err.status === 400 && /smtp/i.test(err.detail))
    },
  })
  const pause = usePauseSequence({ onSuccess: () => toast.success("Sequence paused") })
  const resume = useUpdateSequence({
    onSuccess: () => toast.success("Sequence resumed"),
  })
  const execute = useExecuteSequence({
    onSuccess: (data) => {
      const n = (data as { enqueued: number }).enqueued ?? 0
      toast.success(`Enqueued ${n} email${n === 1 ? "" : "s"}`)
    },
  })
  const enroll = useEnrollLeads({
    onSuccess: (data) => {
      const r = data as { enrolled: number; skipped: { lead_id: number }[] }
      const skipped = r.skipped?.length ?? 0
      toast.success(
        `Enrolled ${r.enrolled} lead${r.enrolled === 1 ? "" : "s"}` +
          (skipped ? ` · ${skipped} skipped` : ""),
      )
      setPickerOpen(false)
    },
  })

  // An open editor holds edits in progress. It stays mounted while the
  // sequence loads again, as it does when the connection returns after the
  // editor was opened from the list's copy.
  if (publicDemo && editing && canAdmin) return <SequenceCreator existing={editing.sequence}
    onCreated={() => setEditing(null)} onCancel={() => setEditing(null)} />
  if (editing && canAdmin) return <SequenceDraftEditor sequence={editing.sequence} restored={editing.restored} scope={scope}
    onClose={() => { setEditing(null); if (online) void seqQuery.refetch() }}
    onSaved={() => { setEditing(null); void seqQuery.refetch() }} />
  if (seqQuery.isLoading && !listed) return <Loading rows={3} />
  if (seqQuery.isError && !(seqQuery.data ?? listed)) {
    if (seqQuery.error instanceof ApiError && seqQuery.error.status === 404) {
      toast.error("Sequence not found")
      onBack()
      return null
    }
    return <ErrorState error={seqQuery.error} onRetry={() => seqQuery.refetch()} />
  }
  // Without a connection the list's copy stands in for a detail that was never opened.
  const seq: (Sequence & { stats?: SeqStats }) | undefined = seqQuery.data ?? listed
  if (!seq) {
    return online ? null : <div className="space-y-2">
      <p role="status" className="text-sm text-muted-foreground">
        Not available offline. Reconnect to open this sequence.
      </p>
      <Button variant="outline" onClick={onBack}>Back to outreach</Button>
    </div>
  }

  if (publicDemo) return <div className="max-w-3xl space-y-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
      <h2 className="text-sm font-medium">{seq.name}</h2>
      <StatusDot status={seq.status} />
      {canAdmin && !readOnly && <Button size="sm" variant="outline"
        onClick={() => setEditing({ sequence: seq, restored: null })}>Edit draft</Button>}
    </div>
    <StepsView steps={seq.steps} />
  </div>

  const stats = seq.stats ?? ({} as SeqStats)
  const isActive = seq.status === "active"
  const stored = draftStore.load(scope, seq.id)

  const statValue = (k: keyof SeqStats | "total"): number => {
    if (k === "sent") return Number(stats.sent ?? stats.emails_sent ?? 0)
    const v = stats[k]
    return typeof v === "number" ? v : 0
  }

  return (
    <div className="max-w-3xl space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack} className="h-7 text-xs">
            ← Back
          </Button>
          <h2 className="text-sm font-medium [overflow-wrap:anywhere]">{seq.name}</h2>
          <StatusDot status={seq.status} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canAdmin && seq.status === "draft" && seq.steps.length > 0 && <Button size="sm" variant="outline"
            onClick={() => setEditing({ sequence: seq, restored: stored })}>Edit draft</Button>}
          <Gate need="admin">
            <Button
              size="sm"
              variant={isActive ? "destructive" : "default"}
              onClick={() => (isActive ? pause.mutate(seq.id) : start.mutate(seq.id))}
              disabled={!online || start.isPending || pause.isPending || (!isActive && !seq.consent_basis?.trim())}
              aria-describedby={online ? undefined : "outreach-offline-reason"}
              className="h-7 gap-1 text-xs"
            >
              {isActive ? (
                <><Pause className="size-3" /> Pause</>
              ) : (
                <><Play className="size-3" /> Activate</>
              )}
            </Button>
          </Gate>
          <Gate need="admin">
            <Button
              size="sm"
              variant="outline"
              onClick={() => execute.mutate(seq.id)}
              disabled={!online || execute.isPending || !isActive}
              aria-describedby={online ? undefined : "outreach-offline-reason"}
              className="h-7 gap-1 text-xs"
            >
              {execute.isPending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Send className="size-3" />
              )}
              Send now
            </Button>
          </Gate>
        </div>
      </div>

      {seq.description?.trim() && (
        <details className="text-sm text-muted-foreground">
          <summary className="w-fit cursor-pointer py-1">Sequence description</summary>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{seq.description}</p>
        </details>
      )}

      {!online && <p id="outreach-offline-reason" role="status" className="sequence-draft-note">{OFFLINE_ACTIONS}</p>}

      {stored && canAdmin && <div className="sequence-draft-note" role="status">
        <p>Unsaved edits on this device only · {refreshedLabel(stored.savedAt, Date.now())}</p>
        <Button variant="outline" onClick={() => setEditing({ sequence: seq, restored: stored })}>Resume editing</Button>
      </div>}

      {/* Auto-paused banner (spec §1.1) */}
      {seq.auto_paused && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-[var(--gtm-warning-surface)] px-3 py-2 text-xs text-[var(--gtm-warning)]">
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-3.5" />
            Auto-paused after delivery issues ({seq.bounce_count} bounces ·{" "}
            {seq.complaint_count} complaints). Resolve, then resume.
          </span>
          <Gate need="admin">
            <Button
              size="sm"
              variant="outline"
              onClick={() => resume.mutate({ id: seq.id, body: { status: "active" } })}
              disabled={!online || resume.isPending}
              className="h-6 gap-1 text-xs"
            >
              <Play className="size-3" /> Resume
            </Button>
          </Gate>
        </div>
      )}

      {!isActive && !seq.consent_basis?.trim() && canAdmin &&
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="activation-basis">Consent basis for activation</Label>
          <Select value="" disabled={!online || updateBasis.isPending} onValueChange={value => {
            if (value) updateBasis.mutate({ id: seq.id, body: { consent_basis: value } })
          }}>
            <SelectTrigger id="activation-basis"><SelectValue placeholder="Select…" /></SelectTrigger>
            <SelectContent>{CONSENT_BASES.map(value =>
              <SelectItem key={value} value={value}>{fmtConsent(value)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      }
      {/* SMTP-not-configured hint for activation */}
      <SmtpStartHint force={startSmtpError} />

      {seq.stats && (seq.status !== "draft" || STAT_CARDS.some(({ key }) => statValue(key) > 0)) && (
        <SectionDisclosure label={
          <span className="flex flex-wrap gap-x-3">
            Delivery
            <span className="text-muted-foreground">{statValue("sent")} sent · {statValue("replied")} replied</span>
            {!!(statValue("failed") + statValue("bounced")) && (
              <span className="text-destructive">{statValue("failed")} failed · {statValue("bounced")} bounced</span>
            )}
          </span>
        }>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-6">
            {STAT_CARDS.map(({ key, label }) => (
              <div key={label}>
                <div className="font-semibold tabular-nums">{statValue(key)}</div>
                <span className="text-xs text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
        </SectionDisclosure>
      )}

      {/* Enroll row */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setPickerOpen(true)}
          disabled={!online}
          aria-describedby={online ? undefined : "outreach-offline-reason"}
          className="h-7 gap-1 text-xs"
        >
          <Users className="size-3" /> Pick leads…
        </Button>
        <div className="flex items-center gap-1.5">
          <Label htmlFor="enroll-consent" className="text-xs text-muted-foreground">
            Consent
          </Label>
          <Select value={consentSource} onValueChange={(v) => setConsentSource(v ?? "")}>
            <SelectTrigger id="enroll-consent" className="h-7 w-[150px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CONSENT_SOURCES.map((c) => (
                <SelectItem key={c} value={c} className="text-xs capitalize">
                  {fmtConsent(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <LeadPicker
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        pending={enroll.isPending}
        onConfirm={(leadIds) => {
          if (!consentSource) {
            toast.error("Choose a consent basis before enrolling")
            return
          }
          enroll.mutate({ id: seq.id, body: { lead_ids: leadIds, consent_source: consentSource } })
        }}
      />

      <Separator />

      {/* Tabs */}
      <Tabs defaultValue="steps">
        <TabsList>
          <TabsTrigger value="steps">Steps</TabsTrigger>
          <TabsTrigger value="sends">Sends log</TabsTrigger>
          <TabsTrigger value="suppressions">Suppressions</TabsTrigger>
        </TabsList>

        <TabsContent value="steps" className="mt-3">
          <StepsView steps={seq.steps} />
        </TabsContent>

        <TabsContent value="sends" className="mt-3">
          <SendsLog id={seq.id} />
        </TabsContent>

        <TabsContent value="suppressions" className="mt-3">
          <SuppressionsView canAdmin={canAdmin} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function SmtpStartHint({ force }: { force?: boolean }) {
  const navigate = useNavigate()
  const smtp = useSmtpStatus()
  if (!force && smtp.data?.configured !== false) return null
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-[var(--gtm-warning-surface)] px-3 py-2 text-xs text-[var(--gtm-warning)]">
      <span className="flex items-center gap-2">
        <AlertCircle className="size-3.5" /> Activation requires SMTP.
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => navigate("/settings?tab=email")}
        className="h-6 gap-1 text-xs"
      >
        <SettingsIcon className="size-3" /> Configure SMTP
      </Button>
    </div>
  )
}

function StepsView({ steps }: { steps: SeqStep[] }) {
  if (steps.length === 0) {
    return <Empty icon={Clock} title="No steps" />
  }
  return (
    <div className="space-y-2">
      {steps.map((step, idx) => (
        <div key={idx} className="flex items-start gap-3">
          <div className="flex flex-col items-center gap-1 pt-1">
            <span className="flex size-6 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
              {idx + 1}
            </span>
            {idx < steps.length - 1 && <div className="h-8 w-px bg-border" />}
          </div>
          <div className="flex-1 rounded-lg border px-3 py-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">{step.subject || "(No subject)"}</span>
              {idx > 0 && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Timer className="size-3" /> +{step.delay_hours}h
                </span>
              )}
            </div>
            <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-sm text-muted-foreground">
              {plainDraftBody(step.body_html) ?? step.body_html}
            </pre>
          </div>
        </div>
      ))}
    </div>
  )
}

const PAGE_SIZE = 25

function SendsLog({ id }: { id: string }) {
  const [page, setPage] = useState(0)
  const sends = useSequenceSends(id)

  if (sends.isLoading) return <Loading rows={4} />
  if (sends.isError) return <ErrorState error={sends.error} onRetry={() => sends.refetch()} />

  const all = sends.data?.sends ?? []
  if (all.length === 0) {
    return <Empty icon={Send} title="No sends yet" />
  }

  const pages = Math.ceil(all.length / PAGE_SIZE)
  const rows = all.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-medium">To</th>
              <th className="px-3 py-2 text-left font-medium">Step</th>
              <th className="px-3 py-2 text-left font-medium">Subject</th>
              <th className="px-3 py-2 text-left font-medium">Status</th>
              <th className="px-3 py-2 text-left font-medium">Sent</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((s) => (
              <tr key={s.id} className="hover:bg-muted/20">
                <td className="px-3 py-1.5">{s.to_email}</td>
                <td className="px-3 py-1.5 tabular-nums">{s.step_number + 1}</td>
                <td className="max-w-[220px] truncate px-3 py-1.5">{s.subject}</td>
                <td className="px-3 py-1.5">
                  <StatusDot status={s.status} />
                  {s.skip_reason && (
                    <span className="ml-1 text-xs text-muted-foreground">({s.skip_reason})</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-muted-foreground">
                  {s.sent_at ? new Date(s.sent_at).toLocaleString() : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          <Button
            size="sm"
            variant="outline"
            className="h-6 text-xs"
            disabled={page === 0}
            onClick={() => setPage((p) => p - 1)}
          >
            Prev
          </Button>
          <span>
            {page + 1} / {pages}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-6 text-xs"
            disabled={page >= pages - 1}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  )
}

function SuppressionsView({ canAdmin }: { canAdmin: boolean }) {
  const supp = useSuppressions()
  const [email, setEmail] = useState("")
  const add = useAddSuppression({
    onSuccess: () => {
      toast.success("Suppression added")
      setEmail("")
    },
  })
  const remove = useRemoveSuppression({
    onSuccess: () => toast.success("Suppression removed"),
  })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 space-y-1">
          <Label htmlFor="supp-email" className="text-xs text-muted-foreground">
            Suppress an email
          </Label>
          <Input
            id="supp-email"
            type="email"
            placeholder="address@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-8 max-w-xs text-xs"
          />
        </div>
        <Gate need="admin">
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1 text-xs"
            disabled={!email.trim() || add.isPending}
            onClick={() => add.mutate(email.trim())}
          >
            <Ban className="size-3" /> Add
          </Button>
        </Gate>
      </div>

      {supp.isLoading ? (
        <Loading rows={3} />
      ) : supp.isError ? (
        <ErrorState error={supp.error} onRetry={() => supp.refetch()} />
      ) : (supp.data?.suppressions ?? []).length === 0 ? (
        <Empty icon={Ban} title="No suppressed addresses" />
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Email</th>
                <th className="px-3 py-2 text-left font-medium">Reason</th>
                <th className="px-3 py-2 text-left font-medium">Source</th>
                <th className="px-3 py-2 text-right font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {(supp.data?.suppressions ?? []).map((s: Suppression) => (
                <tr key={s.id} className="hover:bg-muted/20">
                  <td className="px-3 py-1.5">{s.email}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">{s.reason || "—"}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">
                    {s.source || "—"}
                    {s.locked && (
                      <Badge variant="secondary" className="ml-1.5 text-xs">locked</Badge>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove suppression ${s.email}`}
                      className="size-6 p-0"
                      disabled={!canAdmin || s.locked || remove.isPending}
                      title={s.locked ? "Locked (unsubscribe/complaint) and cannot be removed." : "Remove"}
                      onClick={() => remove.mutate(s.email)}
                    >
                      <XCircle className="size-3.5 text-muted-foreground" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
