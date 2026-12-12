// Editor for the steps of a draft sequence.
//
// Edits are written to the device as they are typed, with the server revision
// they started from, so they survive a reload, an app kill or a lost
// connection. Nothing is sent on its own: Save checks who is signed in and the
// server's current revision first, and a changed revision is shown beside the
// user's version for them to decide.

import { useEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Timer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useConfirm } from "@/components/dialog-provider"
import { useLeaveGuard } from "@/features/navigation/leave-guard-provider"
import { ApiError, getSequence, saveSequenceDraft, type SeqStep, type Sequence } from "@/lib/api"
import { getActiveWorkspace } from "@/lib/auth"
import { copyText } from "@/lib/insecure-context"
import { toast } from "@/lib/notify"
import { draftStore, offlineServer, useConnectivity } from "@/lib/offline"
import {
  plainDraftBody, reconcileDraft, sameSteps, saveDraft, stepsAsText, toEditorSteps,
  type DraftScope, type LocalDraft, type Reconciliation, type SaveDeps, type SaveOutcome, type ServerSequence,
} from "@/lib/offline/outreach-drafts"
import { refreshedLabel } from "@/lib/offline/query-persistence"
import { queryKeys } from "@/lib/query-client"
import { MAX_DELAY_HOURS, stepError } from "./sequence-validation"

const stepName = (index: number) => index === 0 ? "Initial email" : `Follow-up ${index}`

const saveDeps: SaveDeps = {
  workspaceId: getActiveWorkspace,
  identity: async () => {
    const response = await fetch("/auth/me")
    if (!response.ok) throw new Error("Sign in again to save this draft.")
    const me = await response.json() as { id: number }
    return { server: offlineServer, userId: me.id, workspaceId: getActiveWorkspace() ?? "" }
  },
  current: async (id) => {
    try {
      return { kind: "found", sequence: await getSequence(id) }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { kind: "missing" }
      throw error
    }
  },
  put: async (id, baseUpdatedAt, steps) => {
    try {
      await saveSequenceDraft(id, baseUpdatedAt, steps)
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return false
      throw error
    }
  },
}

type Review = Exclude<SaveOutcome, { kind: "saved" } | { kind: "unchanged" }>

export function SequenceDraftEditor({ sequence, restored, scope, onSaved, onClose }: {
  /** The sequence as last loaded; possibly from the device cache. */
  sequence: Sequence
  /** Unsaved edits found on this device for this sequence. */
  restored: LocalDraft | null
  scope: DraftScope
  onSaved: () => void
  onClose: () => void
}) {
  const client = useQueryClient()
  const confirm = useConfirm()
  const { online } = useConnectivity()
  const [base, setBase] = useState(() => restored
    ? { updatedAt: restored.baseUpdatedAt, steps: restored.baseSteps }
    : { updatedAt: sequence.updated_at, steps: sequence.steps })
  const [steps, setSteps] = useState<SeqStep[]>(() => restored?.steps ?? toEditorSteps(sequence.steps))
  // When the edits were last written to the device; false when they could not be.
  const [kept, setKept] = useState<number | false | null>(restored?.savedAt ?? null)
  const lastStored = useRef(restored)
  const clearStored = () => {
    if (lastStored.current) draftStore.removeIfUnchanged(lastStored.current)
    lastStored.current = null
  }
  const [resumed, setResumed] = useState(!!restored)
  const [found, setFound] = useState<Reconciliation | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const dirty = !sameSteps(steps, toEditorSteps(base.steps))

  const draftOf = (edited: SeqStep[], from = base): LocalDraft => ({
    v: 1, scope, sequenceId: sequence.id, sequenceName: sequence.name,
    baseUpdatedAt: from.updatedAt, baseSteps: from.steps, steps: edited, savedAt: Date.now(),
  })

  const edit = (index: number, field: "subject" | "body_html" | "delay_hours", value: string | number) => {
    const next = steps.map((step, at) => at === index ? { ...step, [field]: value } : step)
    setSteps(next)
    if (sameSteps(next, toEditorSteps(base.steps))) {
      clearStored()
      setKept(null)
    } else {
      const draft = draftOf(next)
      const stored = draftStore.save(draft)
      if (stored) lastStored.current = draft
      setKept(stored ? draft.savedAt : false)
    }
  }

  // Look at the server's copy without writing: on resuming stored edits, and
  // each time the connection comes back while there are edits to save.
  useEffect(() => {
    const draft = online ? draftStore.load(scope, sequence.id) : null
    if (!draft) return
    let stale = false
    saveDeps.current(sequence.id).then((server) => {
      if (!stale) setFound(reconcileDraft(draft, scope, server))
    }, () => { /* the save itself reports what is wrong */ })
    return () => { stale = true }
  }, [online, scope, sequence.id])

  const save = useMutation({
    mutationFn: (reviewed?: string | null) => saveDraft(saveDeps, draftOf(steps), reviewed),
    onSuccess: (outcome) => {
      if (outcome.kind !== "saved" && outcome.kind !== "unchanged") {
        setReview(outcome)
        return
      }
      clearStored()
      release()
      void client.invalidateQueries({ queryKey: queryKeys.outreach.sequences })
      void client.invalidateQueries({ queryKey: queryKeys.outreach.sequence(sequence.id) })
      toast.success(outcome.kind === "saved" ? "Draft updated" : "The workspace already has these edits")
      onSaved()
    },
  })
  // Edits on the device are not lost by leaving; only warn when they could not be stored.
  const release = useLeaveGuard({ dirty: dirty && kept === false, busy: save.isPending })

  const submit = (reviewed?: string | null) => {
    const error = stepError(steps)
    if (error) return toast.error(error)
    save.mutate(reviewed)
  }

  const copyMine = async () => {
    if (await copyText(stepsAsText(steps))) toast.success("Your text was copied")
    else toast.error("Could not copy your text")
  }

  const discard = async () => {
    if (dirty && !(await confirm({
      title: "Discard your edits?",
      description: "Your unsaved edits to this draft are removed from this device. The workspace copy is not changed.",
      confirmLabel: "Discard edits", cancelLabel: "Keep editing", destructive: true,
    }))) return
    clearStored()
    release()
    onClose()
  }

  const takeServer = (server: ServerSequence) => {
    clearStored()
    setBase({ updatedAt: server.updated_at, steps: server.steps })
    setSteps(toEditorSteps(server.steps))
    setKept(null)
    setResumed(false)
    setFound(null)
    setReview(null)
    save.reset()
    void client.invalidateQueries({ queryKey: queryKeys.outreach.sequence(sequence.id) })
    toast.success("Showing the workspace version")
  }

  if (review) return <DraftReview
    name={sequence.name} review={review} mine={steps} pending={save.isPending}
    error={save.isError ? saveError(save.error) : null}
    onKeepMine={(revision) => submit(revision)}
    onTakeServer={takeServer}
    onCopy={copyMine}
    onDiscard={discard}
    onBack={() => { setReview(null); save.reset() }}
  />

  const keptLabel = typeof kept === "number" ? refreshedLabel(kept, Date.now()) : ""
  const blocked = found && found.kind !== "ready" && found.kind !== "unchanged" ? found as Review : null
  return <section className="account-draft-composer sequence-draft-editor" aria-label="Edit sequence draft">
    <h2 className="text-lg font-semibold">{sequence.name}</h2>

    {resumed && dirty && kept !== false && <p className="sequence-draft-note" role="status">
      Restored your unsaved edits from this device, last changed {keptLabel}.
    </p>}

    <fieldset disabled={save.isPending} className="min-w-0 space-y-3">
      {steps.map((step, index) => (
        <Card key={index}>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-xs font-medium">
                <span className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">
                  {index + 1}
                </span>
                {index === 0 ? "Initial Email" : `Follow-up ${index}`}
              </CardTitle>
              {index > 0 && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Timer className="size-3" />
                  <Input
                    type="number"
                    min={0}
                    max={MAX_DELAY_HOURS}
                    aria-label={`Delay hours before step ${index + 1}`}
                    value={step.delay_hours}
                    onChange={(event) => edit(index, "delay_hours", Number(event.target.value))}
                    className="h-6 w-14 text-center text-xs"
                  />
                  <span>hrs after prev</span>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor={`step-subj-${index}`} className="text-xs text-muted-foreground">Subject</Label>
              <Input
                id={`step-subj-${index}`}
                value={step.subject}
                onChange={(event) => edit(index, "subject", event.target.value)}
                className="text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`step-body-${index}`} className="text-xs text-muted-foreground">
                {base.steps[index] && plainDraftBody(base.steps[index].body_html) === null ? "Body (HTML)" : "Body"}
              </Label>
              <Textarea
                id={`step-body-${index}`}
                value={step.body_html}
                onChange={(event) => edit(index, "body_html", event.target.value)}
                className="account-draft-body"
              />
            </div>
          </CardContent>
        </Card>
      ))}
    </fieldset>

    {blocked && <div className="sequence-draft-note" data-tone="attention" role="status">
      <p>{blocked.kind === "conflict"
        ? "This draft changed in the workspace after you started editing."
        : blockedReason(blocked)}</p>
      <Button variant="outline" onClick={() => setReview(blocked)}>
        {blocked.kind === "conflict" ? "Review changes" : "See your options"}
      </Button>
    </div>}

    {dirty && <p id="sequence-draft-status" className="sequence-draft-note" role="status"
      data-tone={kept === false ? "attention" : undefined}>
      {kept === false
        ? "These edits could not be stored on this device. Save them before you leave this page."
        : !online
          ? `Edits saved on this device ${keptLabel}. Reconnect to save them to the workspace.`
          : found?.kind === "ready" && resumed
            ? `Edits saved on this device ${keptLabel}. The workspace copy has not changed since you started; save when you are ready.`
            : `Edits saved on this device ${keptLabel}. Not yet saved to the workspace.`}
    </p>}

    {save.isError && <p role="alert">{saveError(save.error)}</p>}
    <div className="sequence-draft-actions">
      <Button onClick={() => blocked ? setReview(blocked) : submit()} disabled={save.isPending || !online || !dirty}
        aria-describedby={dirty ? "sequence-draft-status" : undefined}>Save changes</Button>
      {/* Edits that could not be stored would be lost by closing: only Save or Discard then. */}
      {!(dirty && kept === false) && <Button variant="ghost" onClick={() => { release(); onClose() }} disabled={save.isPending}>
        {dirty ? "Close and keep edits" : "Close"}
      </Button>}
      {dirty && <Button variant="ghost" onClick={() => void discard()} disabled={save.isPending}>Discard edits</Button>}
    </div>
  </section>
}

function saveError(error: unknown): string {
  if (error instanceof TypeError) return "Could not reach the server. Reconnect and try saving again."
  return error instanceof Error ? error.message : "Could not save the draft."
}

function blockedReason(review: Review): string {
  if (review.kind === "locked") {
    return `This sequence is now ${review.server.status}, so its steps can no longer be edited as a draft. Your edits were not applied.`
  }
  if (review.kind === "missing") return "This sequence was deleted in the workspace. Your edits were not applied."
  if (review.kind === "identity-mismatch") {
    return "These edits were made under a different account or workspace. They were not applied."
  }
  return ""
}

function StepText({ step }: { step: SeqStep | undefined }) {
  if (!step) return <p className="sequence-conflict-absent">Not in this version</p>
  return <>
    <p className="sequence-conflict-subject">{step.subject || "No subject"}</p>
    <p className="sequence-conflict-body">{step.body_html || "No body"}</p>
  </>
}

function DraftReview({ name, review, mine, pending, error, onKeepMine, onTakeServer, onCopy, onDiscard, onBack }: {
  name: string
  review: Review
  mine: SeqStep[]
  pending: boolean
  error: string | null
  onKeepMine: (revision: string | null) => void
  onTakeServer: (server: ServerSequence) => void
  onCopy: () => void
  onDiscard: () => void
  onBack: () => void
}) {
  if (review.kind !== "conflict") {
    return <section className="sequence-conflict" aria-labelledby="sequence-conflict-title">
      <h2 id="sequence-conflict-title">Your edits could not be applied</h2>
      <p role="status">{blockedReason(review)} Copy your text if you want to keep it.</p>
      <article className="sequence-conflict-step">
        <h3>Your draft of {name}</h3>
        {mine.map((step, index) => <div key={index} className="sequence-conflict-pane">
          <h4>{stepName(index)}</h4>
          <StepText step={step} />
        </div>)}
      </article>
      <div className="sequence-conflict-actions">
        <Button onClick={onCopy}>Copy my text</Button>
        <Button variant="outline" onClick={onBack}>Back to my draft</Button>
        <Button variant="ghost" onClick={onDiscard}>Discard my edits</Button>
      </div>
    </section>
  }

  const theirs = toEditorSteps(review.server.steps)
  const count = Math.max(mine.length, theirs.length)
  const changedAt = review.server.updated_at ? new Date(review.server.updated_at) : null
  return <section className="sequence-conflict" aria-labelledby="sequence-conflict-title">
    <h2 id="sequence-conflict-title">Review changes before saving</h2>
    <p role="status">
      {name} changed in the workspace{changedAt && !Number.isNaN(changedAt.getTime())
        ? ` ${refreshedLabel(changedAt.getTime(), Date.now())}` : ""} after you started editing.
      Nothing is sent to the workspace until you choose.
    </p>
    {Array.from({ length: count }, (_, index) => {
      const same = !!mine[index] && !!theirs[index] && sameSteps([mine[index]], [theirs[index]])
      return <article key={index} className="sequence-conflict-step">
        <h3>{stepName(index)}</h3>
        {same ? <p className="sequence-conflict-same">The same in both versions.</p> : <div className="sequence-conflict-panes">
          <section className="sequence-conflict-pane" aria-label={`Your draft: ${stepName(index)}`}>
            <h4>Your draft</h4>
            <StepText step={mine[index]} />
          </section>
          <section className="sequence-conflict-pane" aria-label={`Workspace version: ${stepName(index)}`}>
            <h4>Workspace version</h4>
            <StepText step={theirs[index]} />
          </section>
        </div>}
      </article>
    })}
    {error && <p role="alert">{error}</p>}
    <p className="sequence-conflict-hint">
      Saving your draft replaces the workspace version shown here. Using the workspace version removes your draft from this device.
    </p>
    <div className="sequence-conflict-actions">
      <Button onClick={() => onKeepMine(review.server.updated_at)} disabled={pending}>Save my draft</Button>
      <Button variant="outline" onClick={() => onTakeServer(review.server)} disabled={pending}>Use workspace version</Button>
      <Button variant="outline" onClick={onCopy} disabled={pending}>Copy my text</Button>
      <Button variant="ghost" onClick={onBack} disabled={pending}>Back to my draft</Button>
    </div>
  </section>
}
