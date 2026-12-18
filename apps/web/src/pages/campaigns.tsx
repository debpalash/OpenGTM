import { copyText } from "@/lib/insecure-context"
import { PageContent, PageHeader, SectionHeading } from "@/design-system/patterns/workbench"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useAuth } from "@/lib/auth-context"
import { useConnectivity } from "@/lib/offline"
import { toast } from "@/lib/notify"
import { Zap, Copy, RefreshCw, CheckCircle2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Disclosure } from "@/components/builder-primitives"
import { Textarea } from "@/components/ui/textarea"
import { TierIcon } from "@/components/semantic-icons"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"

interface GeneratedEmail {
  subject: string
  body: string
  company: string
}

export default function CampaignsPage() {
  const { activeWorkspaceId } = useAuth()
  const { online } = useConnectivity()
  const [selectedTier, setSelectedTier] = useState("hot")
  const [tone, setTone] = useState("professional")
  const [valueProp, setValueProp] = useState("")
  const [context, setContext] = useState("")
  const [generating, setGenerating] = useState(false)
  const [emails, setEmails] = useState<GeneratedEmail[]>([])
  const [copied, setCopied] = useState<number | null>(null)

  const recipients = useQuery({
    queryKey: ["campaign-recipients", activeWorkspaceId, selectedTier],
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/leads?limit=100&tier=${selectedTier}`, { signal })
      if (!response.ok) throw new Error("Could not load leads")
      const data = await response.json()
      const rows = Array.isArray(data) ? data : data?.leads
      if (!Array.isArray(rows)) throw new Error("Invalid lead list")
      return rows.filter(lead => Number.isInteger(lead?.id) && typeof lead.email === "string" && lead.email.includes("@"))
        .map((lead): number => lead.id)
    },
    retry: false,
  })
  const leads = recipients.data ?? []
  const loading = recipients.isPending || recipients.isFetching

  const generateEmails = async () => {
    if (!valueProp.trim()) {
      toast.error("Enter your value proposition first")
      return
    }
    if (leads.length === 0) {
      toast.error("No leads with emails in this tier")
      return
    }

    setGenerating(true)

    try {
      const res = await fetch("/api/campaigns/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lead_ids: leads.slice(0, 5),
          value_proposition: valueProp.trim(),
          extra_context: context.trim(),
          tone,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        toast.error(typeof data?.detail === "string" ? data.detail : `Email generation failed (HTTP ${res.status})`)
        return
      }
      if (!Array.isArray(data?.emails) || !data.emails.every((email: GeneratedEmail) =>
        typeof email?.company === "string" && typeof email.subject === "string" && typeof email.body === "string"
      )) throw new Error("Invalid generation response")
      const generated = data.emails
      if (generated.length > 0) {
        setEmails(generated)
        setCopied(null)
        toast.success(`Drafted ${generated.length} of ${Math.min(5, leads.length)}`)
      } else {
        toast.error("No emails generated. Check the selected leads and AI provider settings.")
      }
    } catch {
      toast.error("Failed to generate emails")
    } finally {
      setGenerating(false)
    }
  }

  const copyEmail = async (idx: number, email: GeneratedEmail) => {
    if (!await copyText(`Subject: ${email.subject}\n\n${email.body}`)) return toast.error("Could not copy the email")
    setCopied(idx)
    toast.success("Email copied")
    setTimeout(() => setCopied(current => current === idx ? null : current), 2000)
  }

  const note = recipients.isError && online
    ? null
    : !online ? "Reconnect to draft."
    : loading ? "Loading leads…"
    : !leads.length ? "No leads with email"
    : leads.length > 5 ? `First 5 of ${leads.length} leads` : null

  return (
    <div className="workbench-page">
      <PageHeader title="Campaigns" />
      <PageContent>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void generateEmails() }}>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="campaign-value">Your offer</label>
            <Textarea
              id="campaign-value"
              className="min-h-24 text-sm"
              maxLength={2000}
              disabled={generating}
              placeholder="e.g. Same-day shipping"
              value={valueProp}
              onChange={(e) => setValueProp(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
            <div className="min-w-0 space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="campaign-tier">Tier</label>
              <Select disabled={generating} value={selectedTier} onValueChange={(v) => {
                if (!v || v === selectedTier) return
                setSelectedTier(v)
                setEmails([])
                setCopied(null)
              }}>
                <SelectTrigger id="campaign-tier" aria-label="Target tier" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="hot"><TierIcon tier="hot" />Hot leads</SelectItem>
                  <SelectItem value="warm"><TierIcon tier="warm" />Warm leads</SelectItem>
                  <SelectItem value="cold"><TierIcon tier="cold" />Cold leads</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="campaign-tone">Tone</label>
              <Select disabled={generating} value={tone} onValueChange={(v) => setTone(v ?? "")}>
                <SelectTrigger id="campaign-tone" aria-label="Tone" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="professional">Professional</SelectItem>
                  <SelectItem value="friendly">Friendly</SelectItem>
                  <SelectItem value="direct">Direct & Bold</SelectItem>
                  <SelectItem value="consultative">Consultative</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <Disclosure label={context.trim() ? "Context added" : "Add context"}>
            <Textarea
              aria-label="Additional context"
              maxLength={4000}
              disabled={generating}
              placeholder="Audience, goals, constraints"
              className="min-h-20"
              value={context}
              onChange={(e) => setContext(e.target.value)}
            />
          </Disclosure>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {recipients.isError && online ? <div role="alert" className="mr-auto text-sm">
              Could not load leads. <Button type="button" variant="outline" size="sm" onClick={() => void recipients.refetch()}>Try again</Button>
            </div> : <p role="status" className="mr-auto text-xs text-muted-foreground empty:hidden">{note}</p>}
            <Button
              type="submit"
              disabled={generating || !online || loading || recipients.isError || !leads.length || !valueProp.trim()}
              className="max-sm:w-full"
            >
              {generating ? (
                <><RefreshCw className="size-4 animate-spin" /> Drafting…</>
              ) : (
                <><Zap className="size-4" /> {leads.length && !recipients.isError ? `Draft ${Math.min(5, leads.length)} ${leads.length === 1 ? "email" : "emails"}` : "Draft emails"}</>
              )}
            </Button>
          </div>
        </form>

        {emails.length > 0 && (
          <section aria-label="Drafts">
            <SectionHeading title={`Drafts (${emails.length})`} />
            <ul className="flex flex-col gap-6">
              {emails.map((email, idx) => (
                <li key={idx} className="min-w-0">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="min-w-0 truncate text-sm font-medium">{email.company}</h3>
                    <Button
                      aria-label={`Copy email for ${email.company}`}
                      variant="ghost"
                      size="icon"
                      onClick={() => copyEmail(idx, email)}
                    >
                      {copied === idx ? (
                        <CheckCircle2 className="size-4 text-green-500" />
                      ) : (
                        <Copy className="size-4" />
                      )}
                    </Button>
                  </div>
                  <p className="text-sm font-medium">Subject: {email.subject}</p>
                  <pre className="mt-1 whitespace-pre-wrap font-sans text-sm leading-relaxed text-muted-foreground">{email.body}</pre>
                </li>
              ))}
            </ul>
          </section>
        )}
      </PageContent>
    </div>
  )
}
