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

import { Disclosure } from "@/components/builder-primitives"
import {
  List, ListRow, PageContent, PageHeader, SectionHeading, StatusBadge, Stats, ViewState,
} from "@/design-system/patterns/workbench"
import { useMemo, useState, type ComponentProps, type ReactNode } from "react"
import { getActiveWorkspace } from "@/lib/auth"
import { useAuth } from "@/lib/auth-context"
import { draftScope, draftStore, useConnectivity } from "@/lib/offline"
import { emailParagraph, plainDraftBody, type LocalDraft } from "@/lib/offline/outreach-drafts"
import { refreshedLabel } from "@/lib/offline/query-persistence"
import { SequenceDraftEditor } from "@/features/outreach/sequence-draft-editor"
import { StepFields } from "@/features/outreach/step-fields"
import { deliveryError, MAX_DAILY_LIMIT, MAX_STEPS, stepError } from "@/features/outreach/sequence-validation"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { fetchSharedRecord } from "@/lib/records"
import { factText, safeExternalURL } from "@/features/records/collection/facts"
import { useLeaveConfirmation, useLeaveGuard } from "@/features/navigation/leave-guard-provider"
import { toast } from "@/lib/notify"
import {
  Plus, MoreHorizontal, Loader2, AlertCircle, AlertTriangle, ExternalLink, X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Loading, ErrorState } from "@/components/states"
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

/// ── Page ──────────────────────────────────────────────────────────────────

type AccountBrief = {
  workspace: string; name: string; draft: string; source: string
  companyId?: string; savedDraft?: boolean; checkedAt?: string
}

/** One frame for every outreach view: the header says where you are, the body is one sheet. */
function OutreachFrame({ children, ...header }: ComponentProps<typeof PageHeader> & { children?: ReactNode }) {
  return (
    <div className="workbench-page">
      <PageHeader {...header} />
      <PageContent>{children}</PageContent>
    </div>
  )
}

/** Status by exception: an active or finished sequence needs no label. */
function SequenceBadges({ seq, unsaved }: { seq: Sequence; unsaved?: boolean }) {
  return <>
    {unsaved && <StatusBadge tone="accent">Unsaved edits</StatusBadge>}
    {seq.auto_paused ? <StatusBadge tone="warning">Auto-paused</StatusBadge>
      : seq.status === "draft" ? <StatusBadge>Draft</StatusBadge>
      : seq.status === "paused" ? <StatusBadge>Paused</StatusBadge> : null}
  </>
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
    const frame = { title: "Draft outreach", back: { label: "Back to outreach", onClick: back } }
    if (full || readOnly) return <OutreachFrame {...frame}><p className="text-sm">{limitMessage}</p></OutreachFrame>
    if (sameWorkspace && roleLoading) return <OutreachFrame {...frame}><Loading rows={2} /></OutreachFrame>
    if (sameWorkspace && confirmedAdmin) {
      return <CompanySequenceCreator key={workspace + ":" + companyId} workspace={workspace} id={companyId}
        onCancel={back} onCreated={id => { back(); openDetail(id) }} />
    }
    return <OutreachFrame {...frame}>
      <p role="alert" className="text-sm">{sameWorkspace
        ? "Only workspace administrators can create sequences."
        : "Open this company in its original workspace."}</p>
    </OutreachFrame>
  }

  if (draftId) {
    return <GroundedDraftDetail id={draftId} onBack={() => setSearchParams({}, { replace: true })} />
  }
  if (view === "create" && confirmedAdmin) {
    return <SequenceCreator brief={brief} onCreated={(id) => openDetail(id)} onCancel={() => setView("list")} />
  }
  if (view === "detail" && selectedId) {
    return <SequenceDetailView id={selectedId} readOnly={readOnly}
      onBack={() => { setView("list"); setSelectedId(null) }} />
  }

  return (
    <OutreachFrame
      title="Outreach"
      meta={!publicDemo && view === "list" ? <SmtpIndicator /> : undefined}
      actions={view === "list" && rows.length > 0 && !full && !readOnly && (
        <Gate need="admin">
          <Button
            disabled={!online}
            title={online ? undefined : "Reconnect to create a sequence."}
            onClick={() => { setBrief(undefined); setView("create") }}
          >
            <Plus /> New sequence
          </Button>
        </Gate>
      )}
    >
      {view === "list" && <>
        {/* Member note: enroll-yes / activate-no asymmetry */}
        {!roleLoading && !canAdmin && !isOwner && (
          <p className="engage-hint">You can enroll leads. Admins activate and send.</p>
        )}
        {publicDemo ? <p className="engage-hint">
          {full || readOnly ? limitMessage : "Save up to five drafts for this session."} No recipients or sending.
        </p> : <GroundedDraftList onOpen={openDraft} />}
        <section aria-label="Sequences" className="engage-section">
          {rows.length > 0 && <SectionHeading title="Sequences" />}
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
      </>}
    </OutreachFrame>
  )
}

/** Where mail goes from. Set up is a problem to fix, so only that gets colour. */
function SmtpIndicator() {
  const { data } = useSmtpStatus()
  if (!data) return null
  return data.configured ? (
    <span className="min-w-0 truncate">{data.email || "SMTP ready"}</span>
  ) : (
    <Link className="flex items-center gap-1.5 rounded-md py-2 text-[var(--gtm-warning)] hover:underline pointer-coarse:min-h-11" to="/settings?tab=email">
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
    <section aria-label="Drafts" className="engage-section">
      <SectionHeading title="Drafts" />
      <List>
        {rows.map((draft) => (
          <ListRow
            key={draft.id}
            title={draft.subject}
            detail={`${draft.person_name} · ${draft.to_email}`}
            meta={draft.contact_status !== "verified" ? <StatusBadge tone="warning">Risky address</StatusBadge> : undefined}
            onClick={() => onOpen(draft.id)}
          />
        ))}
      </List>
    </section>
  )
}

function GroundedDraftDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const draft = useGroundedDraft(id)
  const [copied, setCopied] = useState(false)
  const back = { label: "Back to outreach", onClick: onBack }

  if (draft.isLoading) return <OutreachFrame title="Draft" back={back}><Loading rows={4} /></OutreachFrame>
  if (draft.isError) {
    return <OutreachFrame title="Draft" back={back}><ErrorState error={draft.error} onRetry={() => draft.refetch()} /></OutreachFrame>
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
    <OutreachFrame
      title={row.person_name}
      back={back}
      actions={<Button variant="outline" onClick={copyDraft}>{copied ? "Copied" : "Copy draft"}</Button>}
    >
      <article className="engage-form" aria-labelledby="draft-subject">
        <div className="grid gap-1">
          <h2 id="draft-subject" className="text-lg font-semibold leading-snug">{row.subject}</h2>
          <p className="engage-hint [overflow-wrap:anywhere]">
            To {row.person_name} &lt;{row.to_email}&gt; · {row.title ? row.title + " at " : ""}{row.company}
          </p>
          <p className="engage-hint">
            {row.contact_status === "verified" ? "Verified address" : "Risky address approved"} · Saved {created}
          </p>
        </div>
        <pre className="whitespace-pre-wrap break-words font-sans text-[0.9375rem] leading-relaxed">{row.body_text}</pre>

        {personalized.length > 0 && <section aria-label="Evidence" className="engage-section">
          <SectionHeading title="Evidence" />
          <ul className="engage-readonly">
            {personalized.map((item) => (
              <li key={item.sentence_id}>
                <span className="text-sm">{item.text}</span>
                <span className="font-mono text-xs text-muted-foreground">{item.claim_ids.join(" · ")}</span>
              </li>
            ))}
          </ul>
          <List label="Sources">
            {sources.map((source) => (
              <li key={source.source_url} className="workbench-row">
                <div className="workbench-row-body">
                  <a href={source.source_url} target="_blank" rel="noreferrer" className="workbench-row-title" data-nav-item>
                    {source.label || "Public evidence"}
                  </a>
                  <div className="workbench-row-detail">
                    Observed {new Date(source.observed_at).toLocaleDateString()} · {Math.round(source.confidence * 100)}% confidence
                  </div>
                </div>
                <ExternalLink aria-hidden="true" className="size-3.5 text-muted-foreground" />
              </li>
            ))}
          </List>
        </section>}

        {(row.send_performed || row.generic_inbox || row.is_role_address) && (
          <div role="alert" className="engage-callout" data-tone="danger">
            <span><AlertTriangle aria-hidden="true" />Safety check failed. Don’t use this draft until someone reviews the saved record.</span>
          </div>
        )}
      </article>
    </OutreachFrame>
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
    return <ViewState title="Reconnect to load sequences" />
  }
  if (rows.length === 0) {
    return (
      <ViewState
        title="No sequences yet"
        action={
          <Gate need="admin">
            <Button onClick={onCreate} disabled={!online}>
              <Plus /> New sequence
            </Button>
          </Gate>
        }
      />
    )
  }

  return (
    <>
      <List label="Sequences">
        {rows.map((seq) => (
          <ListRow
            key={seq.id}
            title={seq.name}
            detail={`${seq.steps.length} ${seq.steps.length === 1 ? "step" : "steps"}${seq.consent_basis ? " · " + fmtConsent(seq.consent_basis) : ""}`}
            meta={<SequenceBadges seq={seq} unsaved={unsaved?.has(seq.id)} />}
            onClick={() => onOpen(seq.id)}
            trailing={!publicDemo && <DropdownMenu>
              <DropdownMenuTrigger render={
                <Button variant="ghost" size="icon" aria-label={`Actions for ${seq.name}`} />
              }>
                <MoreHorizontal />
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
          />
        ))}
      </List>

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
  const frame = { title: "Draft outreach", back: { label: "Back to outreach", onClick: onCancel } }
  if (company.isLoading) return <OutreachFrame {...frame}><Loading rows={3} /></OutreachFrame>
  if (company.isError || !company.data) return <OutreachFrame {...frame}>
    <ErrorState error={company.error} onRetry={() => company.refetch()} />
  </OutreachFrame>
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

  const messages = (
    <div className="engage-steps">
      {steps.map((step, idx) => (
        <StepFields
          key={idx}
          index={idx}
          step={step}
          onChange={(field, value) => updateStep(idx, field, value)}
          onRemove={steps.length > 1 ? () => removeStep(idx) : undefined}
          fields={!publicDemo}
          subjectMax={publicDemo ? 160 : undefined}
          bodyMax={publicDemo ? 1900 : undefined}
          subjectPlaceholder="A question for {{company}}"
          bodyPlaceholder="Hi {{name}},"
        />
      ))}
      <div>
        <Button
          type="button"
          variant="ghost"
          onClick={addStep}
          disabled={steps.length >= (publicDemo ? 5 : MAX_STEPS)}
        >
          <Plus /> Add follow-up
        </Button>
      </div>
    </div>
  )

  const nameField = (
    <div className="engage-field">
      <Label htmlFor="seq-name">Sequence name</Label>
      <Input
        id="seq-name"
        maxLength={publicDemo ? 120 : undefined}
        placeholder="SaaS founders"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
    </div>
  )

  const consentField = (
    <div className="engage-field">
      <Label htmlFor="seq-consent">Consent basis</Label>
      <Select value={consentBasis} onValueChange={(v) => setConsentBasis(v ?? "")}>
        <SelectTrigger id="seq-consent" className="w-full">
          <SelectValue placeholder="Select…" />
        </SelectTrigger>
        <SelectContent>
          {CONSENT_BASES.map((c) => (
            <SelectItem key={c} value={c} className="capitalize">
              {fmtConsent(c)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )

  const delivery = (
    <div className="engage-grid">
      <div className="engage-field engage-wide">
        <Label htmlFor="seq-desc">Description</Label>
        <Input
          id="seq-desc"
          placeholder="Optional internal note"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <div className="engage-field">
        <Label htmlFor="seq-limit">Daily limit</Label>
        <Input
          id="seq-limit"
          type="number"
          min={1}
          max={MAX_DAILY_LIMIT}
          value={dailyLimit}
          onChange={(e) => setDailyLimit(e.target.value)}
        />
      </div>
      <div className="engage-field">
        <Label htmlFor="seq-tz">Timezone</Label>
        <Input
          id="seq-tz"
          placeholder="UTC"
          value={tz}
          onChange={(e) => setTz(e.target.value)}
        />
      </div>
      <div className="engage-field">
        <Label htmlFor="seq-ws">Start hour</Label>
        <Input
          id="seq-ws"
          type="number"
          min={0}
          max={23}
          value={windowStart}
          onChange={(e) => setWindowStart(e.target.value)}
        />
      </div>
      <div className="engage-field">
        <Label htmlFor="seq-we">End hour</Label>
        <Input
          id="seq-we"
          type="number"
          min={1}
          max={23}
          value={windowEnd}
          onChange={(e) => setWindowEnd(e.target.value)}
        />
      </div>
    </div>
  )

  return (
    <OutreachFrame
      title={existing ? "Edit draft" : brief?.companyId ? "Draft outreach" : "New sequence"}
      back={{ label: brief?.companyId ? "Back to outreach" : "Back", onClick: () => void onCancel() }}
      actions={
        <Gate need="admin">
          <Button onClick={handleCreate} disabled={pending || !online || (!!existing && initialRevision === revision)}>
            {pending && <Loader2 className="animate-spin" />}
            {existing ? "Save changes" : brief || publicDemo ? "Save draft sequence" : "Create sequence"}
          </Button>
        </Gate>
      }
    >
      <fieldset disabled={pending} className="engage-form">
        {brief?.companyId && <section aria-label="Draft source" className="account-draft-source">
          <Link className="account-draft-company" to={`/companies?record=${encodeURIComponent(brief.companyId)}`}>{brief.name}</Link>
          <div>
            <span>{brief.savedDraft ? "Saved brief" : "Template: general introduction"}</span>
            {brief.source && <a href={brief.source} target="_blank" rel="noopener noreferrer">
              {brief.savedDraft ? "Research source" : "Company source"}<ExternalLink aria-hidden="true" /></a>}
            {brief.checkedAt && <span>Checked {brief.checkedAt}</span>}
          </div>
        </section>}
        {(!brief || publicDemo) && <div className="engage-grid">
          {nameField}
          {publicDemo && <p className="engage-hint self-end">
            Plain text only. No links, email addresses or HTML. Nothing will be sent.
          </p>}
        </div>}
        {messages}
        {publicDemo ? null : brief ? <Disclosure label="Sequence settings">
          <div className="engage-grid">{nameField}{consentField}</div>
          {delivery}
        </Disclosure> : <>
          <div className="engage-grid">{consentField}</div>
          <Disclosure label="Delivery" summary={deliveryError(dailyLimit, windowStart, windowEnd)
            ? "Check delivery settings"
            : dailyLimit + "/day · " + windowStart + ":00–" + windowEnd + ":00 " + (tz.trim() || "UTC")}>
            {delivery}
          </Disclosure>
        </>}
        {!online && <p className="engage-hint" role="status">Keep this page open. Reconnect to save.</p>}
        {brief && !publicDemo && <p className="engage-hint">Saving won’t enroll leads or send email.</p>}
      </fieldset>
    </OutreachFrame>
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
/** Always shown on a running sequence; the rest only when they are not zero. */
const CORE_STATS = new Set<string>(["total", "sent", "replied"])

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

  const back = { label: "Back to outreach", onClick: onBack }

  // An open editor holds edits in progress. It stays mounted while the
  // sequence loads again, as it does when the connection returns after the
  // editor was opened from the list's copy.
  if (publicDemo && editing && canAdmin) return <SequenceCreator existing={editing.sequence}
    onCreated={() => setEditing(null)} onCancel={() => setEditing(null)} />
  if (editing && canAdmin) return <SequenceDraftEditor sequence={editing.sequence} restored={editing.restored} scope={scope}
    onClose={() => { setEditing(null); if (online) void seqQuery.refetch() }}
    onSaved={() => { setEditing(null); void seqQuery.refetch() }} />
  if (seqQuery.isLoading && !listed) return <OutreachFrame title="Outreach" back={back}><Loading rows={3} /></OutreachFrame>
  if (seqQuery.isError && !(seqQuery.data ?? listed)) {
    if (seqQuery.error instanceof ApiError && seqQuery.error.status === 404) {
      toast.error("Sequence not found")
      onBack()
      return null
    }
    return <OutreachFrame title="Outreach" back={back}><ErrorState error={seqQuery.error} onRetry={() => seqQuery.refetch()} /></OutreachFrame>
  }
  // Without a connection the list's copy stands in for a detail that was never opened.
  const seq: (Sequence & { stats?: SeqStats }) | undefined = seqQuery.data ?? listed
  if (!seq) {
    return online ? null : <OutreachFrame title="Outreach" back={back}>
      <p role="status" className="text-sm text-muted-foreground">
        Not available offline. Reconnect to open this sequence.
      </p>
    </OutreachFrame>
  }

  if (publicDemo) return <OutreachFrame title={seq.name} back={back} meta={<SequenceBadges seq={seq} />}
    actions={canAdmin && !readOnly && <Button variant="outline"
      onClick={() => setEditing({ sequence: seq, restored: null })}>Edit draft</Button>}>
    <StepsView steps={seq.steps} />
  </OutreachFrame>

  const stats = seq.stats ?? ({} as SeqStats)
  const isActive = seq.status === "active"
  const stored = draftStore.load(scope, seq.id)

  const statValue = (k: keyof SeqStats | "total"): number => {
    if (k === "sent") return Number(stats.sent ?? stats.emails_sent ?? 0)
    const v = stats[k]
    return typeof v === "number" ? v : 0
  }
  // Pending and scheduled are both "waiting to go out".
  const statItems = STAT_CARDS.filter(({ key }) => key !== "pending" && key !== "scheduled" && (CORE_STATS.has(String(key)) || statValue(key) > 0))
    .map(({ key, label }) => ({ label, value: statValue(key) }))
  const queued = statValue("pending") + statValue("scheduled")
  if (queued > 0) statItems.splice(1, 0, { label: "Queued", value: queued })

  return (
    <OutreachFrame
      title={seq.name}
      back={back}
      meta={seq.auto_paused ? undefined : <SequenceBadges seq={seq} />}
      actions={<>
        {canAdmin && seq.status === "draft" && seq.steps.length > 0 && <Button variant="ghost"
          onClick={() => setEditing({ sequence: seq, restored: stored })}>Edit draft</Button>}
        <Gate need="admin">
          <Button
            variant="outline"
            onClick={() => execute.mutate(seq.id)}
            disabled={!online || execute.isPending || !isActive}
            aria-describedby={online ? undefined : "outreach-offline-reason"}
          >
            {execute.isPending && <Loader2 className="animate-spin" />}
            Send now
          </Button>
        </Gate>
        <Gate need="admin">
          <Button
            variant={isActive ? "outline" : "default"}
            onClick={() => (isActive ? pause.mutate(seq.id) : start.mutate(seq.id))}
            disabled={!online || start.isPending || pause.isPending || (!isActive && !seq.consent_basis?.trim())}
            aria-describedby={online ? undefined : "outreach-offline-reason"}
          >
            {isActive ? "Pause" : "Activate"}
          </Button>
        </Gate>
      </>}
    >
      {seq.description?.trim() && (
        <Disclosure label="Sequence description">
          <p className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{seq.description}</p>
        </Disclosure>
      )}

      {!online && <p id="outreach-offline-reason" role="status" className="sequence-draft-note">{OFFLINE_ACTIONS}</p>}

      {stored && canAdmin && <div className="sequence-draft-note" role="status">
        <p>Unsaved edits on this device only · {refreshedLabel(stored.savedAt, Date.now())}</p>
        <Button variant="outline" onClick={() => setEditing({ sequence: seq, restored: stored })}>Resume editing</Button>
      </div>}

      {/* Auto-paused: a delivery problem to resolve before it can resume */}
      {seq.auto_paused && (
        <div className="engage-callout">
          <span>
            <AlertTriangle aria-hidden="true" />
            Auto-paused after delivery issues ({seq.bounce_count} bounces ·{" "}
            {seq.complaint_count} complaints). Resolve, then resume.
          </span>
          <Gate need="admin">
            <Button
              variant="outline"
              onClick={() => resume.mutate({ id: seq.id, body: { status: "active" } })}
              disabled={!online || resume.isPending}
            >
              Resume
            </Button>
          </Gate>
        </div>
      )}

      {!isActive && !seq.consent_basis?.trim() && canAdmin &&
        <div className="engage-row">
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
        <Stats items={statItems} />
      )}

      {/* Enroll: who is added, and on what consent */}
      <div className="engage-row">
        <Label htmlFor="enroll-consent" className="engage-muted font-normal">Consent</Label>
        <Select value={consentSource} onValueChange={(v) => setConsentSource(v ?? "")}>
          <SelectTrigger id="enroll-consent" className="w-[11rem]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CONSENT_SOURCES.map((c) => (
              <SelectItem key={c} value={c} className="capitalize">
                {fmtConsent(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          onClick={() => setPickerOpen(true)}
          disabled={!online}
          aria-describedby={online ? undefined : "outreach-offline-reason"}
        >
          Pick leads…
        </Button>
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

      <Tabs defaultValue="steps">
        <TabsList>
          <TabsTrigger value="steps">Steps</TabsTrigger>
          <TabsTrigger value="sends">Sends</TabsTrigger>
          <TabsTrigger value="suppressions">Suppressions</TabsTrigger>
        </TabsList>

        <TabsContent value="steps" className="mt-5">
          <StepsView steps={seq.steps} />
        </TabsContent>

        <TabsContent value="sends" className="mt-5">
          <SendsLog id={seq.id} />
        </TabsContent>

        <TabsContent value="suppressions" className="mt-5">
          <SuppressionsView canAdmin={canAdmin} />
        </TabsContent>
      </Tabs>
    </OutreachFrame>
  )
}

function SmtpStartHint({ force }: { force?: boolean }) {
  const navigate = useNavigate()
  const smtp = useSmtpStatus()
  if (!force && smtp.data?.configured !== false) return null
  return (
    <div className="engage-callout">
      <span><AlertCircle aria-hidden="true" />Activation requires SMTP.</span>
      <Button variant="outline" onClick={() => navigate("/settings?tab=email")}>
        Configure SMTP
      </Button>
    </div>
  )
}

function StepsView({ steps }: { steps: SeqStep[] }) {
  if (steps.length === 0) {
    return <ViewState title="No steps" />
  }
  return (
    <ol className="engage-readonly">
      {steps.map((step, idx) => (
        <li key={idx}>
          <div className="engage-readonly-head">
            <strong>{idx + 1}. {step.subject || "(No subject)"}</strong>
            {idx > 0 && <span>+{step.delay_hours}h</span>}
          </div>
          <pre>{plainDraftBody(step.body_html) ?? step.body_html}</pre>
        </li>
      ))}
    </ol>
  )
}

const PAGE_SIZE = 25

const when = (iso: string | null) => iso
  ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  : ""

/** A send's outcome; a plain "sent" needs no label. */
function SendStatus({ status, reason }: { status: string; reason: string | null }) {
  if (status === "sent") return null
  const tone = status === "replied" ? "positive" : status === "bounced" || status === "failed" ? "danger" : "neutral"
  return <StatusBadge tone={tone}>{status}{reason ? ` (${reason})` : ""}</StatusBadge>
}

function SendsLog({ id }: { id: string }) {
  const [page, setPage] = useState(0)
  const sends = useSequenceSends(id)

  if (sends.isLoading) return <Loading rows={4} />
  if (sends.isError) return <ErrorState error={sends.error} onRetry={() => sends.refetch()} />

  const all = sends.data?.sends ?? []
  if (all.length === 0) {
    return <ViewState title="No sends yet" />
  }

  const pages = Math.ceil(all.length / PAGE_SIZE)
  const rows = all.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)

  return (
    <div className="engage-section">
      <List label="Sends">
        {rows.map((s) => (
          <ListRow
            key={s.id}
            title={s.to_email}
            detail={`Step ${s.step_number + 1} · ${s.subject}`}
            meta={<>
              <SendStatus status={s.status} reason={s.skip_reason} />
              <span>{when(s.sent_at) || "—"}</span>
            </>}
          />
        ))}
      </List>
      {pages > 1 && (
        <div className="engage-row justify-end text-xs text-muted-foreground">
          <Button
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage((p) => p - 1)}
          >
            Prev
          </Button>
          <span>
            {page + 1} / {pages}
          </span>
          <Button
            variant="outline"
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
  const rows = supp.data?.suppressions ?? []

  return (
    <div className="engage-section">
      <div className="engage-row">
        <Label htmlFor="supp-email" className="sr-only">Suppress an email</Label>
        <Input
          id="supp-email"
          type="email"
          placeholder="Suppress an email address"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="engage-grow max-w-sm"
        />
        <Gate need="admin">
          <Button
            variant="outline"
            disabled={!email.trim() || add.isPending}
            onClick={() => add.mutate(email.trim())}
          >
            Add
          </Button>
        </Gate>
      </div>

      {supp.isLoading ? (
        <Loading rows={3} />
      ) : supp.isError ? (
        <ErrorState error={supp.error} onRetry={() => supp.refetch()} />
      ) : rows.length === 0 ? (
        <ViewState title="No suppressed addresses" />
      ) : (
        <List label="Suppressions">
          {rows.map((s: Suppression) => (
            <ListRow
              key={s.id}
              title={s.email}
              detail={[s.reason, s.source].filter(Boolean).join(" · ") || undefined}
              meta={s.locked ? <StatusBadge>Locked</StatusBadge> : undefined}
              trailing={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove suppression ${s.email}`}
                  disabled={!canAdmin || s.locked || remove.isPending}
                  title={s.locked ? "Locked (unsubscribe/complaint) and cannot be removed." : "Remove"}
                  onClick={() => remove.mutate(s.email)}
                >
                  <X />
                </Button>
              }
            />
          ))}
        </List>
      )}
    </div>
  )
}
