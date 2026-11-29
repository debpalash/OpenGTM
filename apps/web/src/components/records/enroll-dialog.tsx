import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { recordAPI } from "@/lib/records"
import { getActiveWorkspace } from "@/lib/auth"
import { toast } from "@/lib/notify"

type Review = { eligible: number; skipped: { reason: string }[] }
function reasons(items: Review["skipped"]) {
  const counts = new Map<string, number>()
  for (const { reason } of items) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return [...counts].map(([reason, count]) => `${count} ${reason.replaceAll("_", " ")}`).join(" · ")
}

export function EnrollPeopleDialog({ ids, onClose, onEnrolled }: { ids: string[]; onClose: () => void; onEnrolled: () => void }) {
  const [sequence, setSequence] = useState("")
  const [consent, setConsent] = useState("")
  const [verifiedOnly, setVerifiedOnly] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const workspace = getActiveWorkspace()
  const sequences = useQuery({ queryKey: ["record-sequences", workspace], queryFn: ({ signal }) => recordAPI<{ sequences: { id: string; name: string }[] }>("outreach/sequences", undefined, "GET", signal) })
  const body = { ids, sequence_id: sequence, verified_only: verifiedOnly }
  const review = useQuery({ queryKey: ["enroll-preview", workspace, sequence, ids, verifiedOnly], enabled: !!sequence, retry: false,
    queryFn: ({ signal }) => recordAPI<Review>("records/person/enroll", { ...body, preview: true }, "POST", signal) })
  async function enroll() {
    setBusy(true)
    setError("")
    try {
      const out = await recordAPI<{ enrolled: number; skipped: Review["skipped"] }>("records/person/enroll", { ...body, consent_source: consent.trim() })
      if (!out.enrolled) { setError(reasons(out.skipped) || "No eligible contacts"); void review.refetch(); return }
      toast.success(`${out.enrolled} enrolled${out.skipped.length ? " · " + reasons(out.skipped) : ""}`)
      onEnrolled()
      onClose()
    } catch (e) { setError(e instanceof Error ? e.message : "Enrollment failed") }
    finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent><DialogHeader>
    <DialogTitle>Review enrollment</DialogTitle><DialogDescription>{ids.length} selected {ids.length === 1 ? "contact" : "contacts"}</DialogDescription>
    </DialogHeader>
    <label className="grid gap-1 text-xs font-medium">Sequence<select aria-label="Sequence" className="h-9 rounded-md border bg-background px-3 text-sm" value={sequence} onChange={e => setSequence(e.target.value)}><option value="">Choose a sequence</option>{sequences.data?.sequences.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
    {sequences.isError && <p role="alert">Could not load sequences.</p>}
    <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={verifiedOnly} onChange={e => setVerifiedOnly(e.target.checked)} />Require verified email</label>
    {sequence && <p role="status" className="text-sm">{review.isPending ? "Checking recipients…" : review.isError ? "Could not check recipients." : `${review.data.eligible} eligible${review.data.skipped.length ? " · " + reasons(review.data.skipped) : ""}`}</p>}
    <label className="grid gap-1 text-xs font-medium">Consent source<Input value={consent} maxLength={120} placeholder="How did they opt in?" onChange={e => setConsent(e.target.value)} /></label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !review.data?.eligible || review.isFetching || !consent.trim()} onClick={() => void enroll()}>Enroll eligible</Button></div>
  </DialogContent></Dialog>
}
