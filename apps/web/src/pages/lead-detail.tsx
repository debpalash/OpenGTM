import { useState, useCallback, useEffect, useRef } from "react"
import { useConfirm } from "@/components/dialog-provider"
import { useParams, useNavigate } from "react-router-dom"
import { toast } from "@/lib/notify"
import {
  Mail, Phone, Globe, Sparkles, Search, MapPin, Loader2, CheckCircle, AlertCircle,
  ExternalLink, Zap, Activity, Send, MoreHorizontal, Check,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  List, ListRow, PageContent, PageHeader, SectionHeading, ViewState,
} from "@/design-system/patterns/workbench"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { EditableCell } from "@/components/editable-cell"
import { MarkdownContent } from "@/components/markdown-content"
import { useLead, useLeadTimeline, useUpdateLead, useUpdateStatus, useDeleteLead } from "@/lib/hooks"
import { enrichLead, type EnrichAction } from "@/lib/api"
import { useQueryClient } from "@tanstack/react-query"
import { queryKeys } from "@/lib/query-client"
import { safeExternalURL } from "@/features/records/collection/facts"

function leadLink(value?: string | null) {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (/^https?:\/\//i.test(text)) return safeExternalURL(text)
  if (!/^(?:\/\/)?[^\s/:?#]+\.[^\s/:?#]+(?::\d+)?(?:[/?#]|$)/.test(text)) return null
  return safeExternalURL("https://" + text.replace(/^\/\//, ""))
}

const STATUS_OPTIONS = ["new", "contacted", "qualified", "negotiating", "converted", "dead"]

const KEY_FIELDS = ["email", "phone", "website", "contact_person", "linkedin_url", "description", "company_size"] as const

/** One quiet label/value row. Values stay editable in place. */
function Fact({ label, children, provenance }: {
  label: string; children: React.ReactNode; provenance?: string
}) {
  return (
    <div className="grid min-h-8 grid-cols-[6rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
        {children}
        {provenance && <span className="text-xs text-muted-foreground">via {provenance}</span>}
      </dd>
    </div>
  )
}

function Facts({ children }: { children: React.ReactNode }) {
  return <dl className="flex flex-col">{children}</dl>
}

function ExternalIcon({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} aria-label={label} target="_blank" rel="noopener noreferrer" className="text-muted-foreground hover:text-foreground">
      <ExternalLink aria-hidden="true" className="size-3.5" />
    </a>
  )
}

// ── Leaflet Map ─────────────────────────────────────────────────
import L from "leaflet"
import "leaflet/dist/leaflet.css"
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png"
import markerIcon from "leaflet/dist/images/marker-icon.png"
import markerShadow from "leaflet/dist/images/marker-shadow.png"
delete (L.Icon.Default.prototype as any)._getIconUrl
L.Icon.Default.mergeOptions({ iconUrl: markerIcon, iconRetinaUrl: markerIcon2x, shadowUrl: markerShadow })

function LeafletMap({ query, show, label, fallbackQueries = [] }: { query: string; show: boolean; label?: string; fallbackQueries?: string[] }) {
  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<L.Map | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  // Geocoding goes to nominatim.openstreetmap.org and tiles to tile.openstreetmap.org, which tells them the
  // address of the lead. So nothing is requested until the user asks for the map.
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    if (!show || !query || !enabled || !mapRef.current) return
    const controller = new AbortController()
    const queries = [query, ...fallbackQueries].filter(Boolean)

    async function geocodeAndRender() {
      for (const q of queries) {
        try {
          const res = await fetch(
            `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=1`,
            { signal: controller.signal, headers: { Accept: "application/json" } }
          )
          const data = await res.json()
          if (data?.[0] && mapRef.current) {
            const lat = parseFloat(data[0].lat), lon = parseFloat(data[0].lon)
            if (mapInstanceRef.current) { mapInstanceRef.current.remove(); mapInstanceRef.current = null }
            const map = L.map(mapRef.current, { zoomControl: false, attributionControl: false }).setView([lat, lon], 14)
            L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png").addTo(map)
            L.control.zoom({ position: "bottomright" }).addTo(map)
            const marker = L.marker([lat, lon]).addTo(map)
            if (label) marker.bindPopup(`<b>${label}</b>`).openPopup()
            mapInstanceRef.current = map
            setLoading(false)
            return
          }
        } catch { if (controller.signal.aborted) return }
      }
      setFailed(true); setLoading(false)
    }
    geocodeAndRender()
    return () => { controller.abort(); if (mapInstanceRef.current) { mapInstanceRef.current.remove(); mapInstanceRef.current = null } }
  }, [query, show, enabled, label, fallbackQueries.join(",")])

  if (!show || !query) return null
  if (!enabled) {
    return (
      <button type="button" onClick={() => setEnabled(true)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
        <ExternalLink className="size-2.5" /> Show map (loads openstreetmap.org)
      </button>
    )
  }
  return (
    <div className="space-y-1.5">
      <div className="relative overflow-hidden rounded-lg">
        {loading && <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-muted-foreground bg-muted/40">Loading map…</div>}
        {failed && <div className="h-[140px] flex items-center justify-center text-xs text-muted-foreground bg-muted/20">Could not locate on map</div>}
        <div ref={mapRef} style={{ height: 140, width: "100%" }} className={failed ? "hidden" : ""} />
      </div>
      <a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}`} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
        <ExternalLink className="size-2.5" /> OpenStreetMap
      </a>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
//  MAIN PAGE COMPONENT
// ═══════════════════════════════════════════════════════════════

export default function LeadDetailPage() {
  const confirm = useConfirm()
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const leadId = Number(id)
  const qc = useQueryClient()
  const { data: lead, isLoading } = useLead(leadId)
  const timeline = useLeadTimeline(leadId)
  const updateLead = useUpdateLead()
  const updateStatus = useUpdateStatus()
  const deleteLead = useDeleteLead()

  const [enriching, setEnriching] = useState<string | null>(null)
  const [researchContent, setResearchContent] = useState("")
  const [enrichLog, setEnrichLog] = useState<Array<{ step: string; message?: string }>>([])
  const [showEnrich, setShowEnrich] = useState(false)

  const handleEnrich = useCallback(async (action: EnrichAction) => {
    if (enriching) return
    setEnriching(action)
    setEnrichLog([])
    if (action === "web_research") setResearchContent("")
    try {
      await enrichLead(leadId, action, (event) => {
        const step = event.step as string
        if (step === "token") setResearchContent(prev => prev + (event.content as string))
        else if (step === "start" || step === "result" || step === "saved") setEnrichLog(prev => [...prev, { step, message: event.message as string }])
        else if (step === "error") { toast.error(event.message as string); setEnrichLog(prev => [...prev, { step: "error", message: event.message as string }]) }
        else if (step === "done") {
          qc.invalidateQueries({ queryKey: queryKeys.leads.detail(leadId) })
          qc.invalidateQueries({ queryKey: queryKeys.leads.all })
          toast.success(`${action.replace("_", " ")} completed`)
        }
      })
    } catch { toast.error("Enrichment failed") }
    finally { setEnriching(null) }
  }, [leadId, enriching, qc])

  const saveField = (field: string, value: string) => updateLead.mutate({ id: leadId, fields: { [field]: value } })

  const back = { label: "Leads", to: "/leads" }
  if (isLoading) return (
    <div className="workbench-page">
      <PageHeader title="Lead" back={back} />
      <PageContent>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-[320px]" />
      </PageContent>
    </div>
  )

  if (!lead) return (
    <div className="workbench-page">
      <PageHeader title="Lead" back={back} />
      <PageContent>
        <ViewState
          kind="error"
          title="Lead not found"
          action={<Button variant="outline" onClick={() => navigate("/leads")}>Back to leads</Button>}
        />
      </PageContent>
    </div>
  )

  const website = leadLink(lead.website)
  const linkedin = leadLink(lead.linkedin_url)
  const location = [lead.city, lead.state].filter(Boolean).join(", ")
  const missing = KEY_FIELDS.filter(key => !(lead as any)[key]).map(key => key.replace(/_/g, " "))
  const complete = Math.round(((KEY_FIELDS.length - missing.length) / KEY_FIELDS.length) * 100)
  const enrichOptions: { action: EnrichAction; label: string; icon: React.ReactNode; hint?: string; off?: boolean }[] = [
    { action: "web_research", label: "AI research", icon: <Search aria-hidden="true" /> },
    { action: "find_emails", label: "Find email", icon: <Mail aria-hidden="true" />, hint: "Patterns" },
    { action: "scrape_website", label: "Scrape website", icon: <Globe aria-hidden="true" />, off: !lead.website },
    { action: "find_phone", label: "Find phone", icon: <Phone aria-hidden="true" /> },
    { action: "find_address", label: "Find address", icon: <MapPin aria-hidden="true" />, hint: "OSM + web" },
  ]

  // Parse decision makers
  let decisionMakers: Array<{ name?: string; title?: string; linkedin?: string; email?: string }> = []
  try { if (lead.decision_makers) decisionMakers = JSON.parse(lead.decision_makers) } catch {}

  // Parse hiring signals
  let hiringSignals: any = null
  try { if ((lead as any).hiring_signals) hiringSignals = JSON.parse((lead as any).hiring_signals) } catch {}

  return (
    <div className="workbench-page">
      <PageHeader
        title={lead.company}
        back={back}
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="More lead actions" title="More lead actions" />}>
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  className="text-destructive"
                  disabled={deleteLead.isPending}
                  onClick={async () => {
                    if (!await confirm({ title: `Delete lead “${lead.company}”?`, description: "This cannot be undone.", confirmLabel: "Delete lead", destructive: true })) return
                    deleteLead.mutate(leadId, {
                      onSuccess: () => { toast.success("Lead deleted"); navigate("/leads") },
                      onError: () => toast.error("Could not delete this lead."),
                    })
                  }}
                >
                  Delete lead
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button aria-expanded={showEnrich} variant={showEnrich ? "secondary" : "outline"} onClick={() => setShowEnrich(!showEnrich)}>
              <Sparkles aria-hidden="true" /> Enrich
            </Button>
          </>
        }
      />
      <PageContent>
        {showEnrich && (
          <section aria-label="Enrich" className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {enrichOptions.map(option => (
                <Button
                  key={option.action}
                  variant="outline"
                  title={option.hint}
                  disabled={!!enriching || option.off}
                  onClick={() => handleEnrich(option.action)}
                >
                  {enriching === option.action ? <Loader2 aria-hidden="true" className="animate-spin" /> : option.icon}
                  {option.label}
                </Button>
              ))}
            </div>
            {enrichLog.length > 0 && (
              <div className="space-y-1">
                {enrichLog.map((log, i) => (
                  <div key={i} className="flex items-start gap-1.5 text-[0.8125rem]">
                    {log.step === "error" ? <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-destructive" /> : <CheckCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />}
                    <span className="text-muted-foreground">{log.message}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <Tabs defaultValue="overview" className="gap-6">
          <TabsList variant="line" aria-label="Lead views" className="-mx-2">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="research">Research</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="flex flex-col gap-8">
            <Facts>
              <Fact label="Status">
                <Select value={lead.status || "new"} disabled={updateStatus.isPending} onValueChange={status => {
                  if (!status || status === lead.status) return
                  updateStatus.mutate({ id: leadId, status }, {
                    onSuccess: () => toast.success(`Status → ${status}`),
                    onError: () => toast.error("Could not update this lead’s status."),
                  })
                }}>
                  <SelectTrigger aria-label="Lead status" className="w-auto gap-1 text-[0.8125rem]"><SelectValue /></SelectTrigger>
                  <SelectContent>{STATUS_OPTIONS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                </Select>
              </Fact>
              <Fact label="Score"><span className="tabular-nums" title={lead.score_tier ? `Tier: ${lead.score_tier}` : undefined}>{lead.score}</span></Fact>
              {lead.source && <Fact label="Source">{lead.source}</Fact>}
              {missing.length > 0 && <Fact label="Missing"><span className="text-muted-foreground">{missing.join(", ")} ({complete}% complete)</span></Fact>}
            </Facts>

            <section className="space-y-2">
              <SectionHeading title="Contact" />
              <Facts>
                <Fact label="Person">
                  <EditableCell value={lead.contact_person || ""} onSave={v => saveField("contact_person", v)} />
                </Fact>
                <Fact label="Title">
                  <EditableCell value={lead.contact_title || ""} onSave={v => saveField("contact_title", v)} />
                </Fact>
                <Fact label="Email" provenance={lead.email_provider || undefined}>
                  <EditableCell value={lead.email || ""} onSave={v => saveField("email", v)} />
                  {lead.email && <ExternalIcon href={`mailto:${lead.email}`} label={`Email ${lead.email}`} />}
                  {lead.email_confidence && (
                    <Badge variant="secondary">{lead.email_confidence === "smtp_verified" ? <><Check aria-hidden="true" />SMTP verified</> : lead.email_confidence}</Badge>
                  )}
                </Fact>
                <Fact label="Phone" provenance={lead.phone_provider || undefined}>
                  <EditableCell value={lead.phone || ""} onSave={v => saveField("phone", v)} />
                </Fact>
                <Fact label="LinkedIn">
                  <EditableCell value={lead.linkedin_url || ""} onSave={v => saveField("linkedin_url", v)} placeholder="URL" />
                  {linkedin && <ExternalIcon href={linkedin} label="Open LinkedIn profile" />}
                </Fact>
                <Fact label="Twitter">
                  <EditableCell value={lead.twitter_url || ""} onSave={v => saveField("twitter_url", v)} placeholder="URL" />
                </Fact>
              </Facts>
            </section>

            <section className="space-y-2">
              <SectionHeading title="Company" />
              <Facts>
                <Fact label="Website">
                  <EditableCell value={lead.website || ""} onSave={v => saveField("website", v)} placeholder="URL" />
                  {website && <ExternalIcon href={website} label="Open company website" />}
                </Fact>
                <Fact label="Location">{location || "—"}</Fact>
                {lead.address && <Fact label="Address">{lead.address}</Fact>}
                <Fact label="Size">
                  <EditableCell value={lead.company_size || ""} onSave={v => saveField("company_size", v)} placeholder="e.g. 50-200" />
                </Fact>
                <Fact label="Industry">
                  <EditableCell value={lead.specialization || ""} onSave={v => saveField("specialization", v)} />
                </Fact>
                <Fact label="Founded">
                  <EditableCell value={lead.founded_year || ""} onSave={v => saveField("founded_year", v)} placeholder="Year" />
                </Fact>
                <Fact label="Revenue">
                  <EditableCell value={lead.revenue_range || ""} onSave={v => saveField("revenue_range", v)} />
                </Fact>
                <Fact label="Facebook">
                  <EditableCell value={lead.facebook_url || ""} onSave={v => saveField("facebook_url", v)} placeholder="URL" />
                </Fact>
              </Facts>
            </section>

            {decisionMakers.length > 0 && (
              <section className="space-y-2">
                <SectionHeading title="Decision makers" />
                <List label="Decision makers">
                  {decisionMakers.map((dm, i) => {
                    const profile = leadLink(dm.linkedin)
                    return (
                      <ListRow
                        key={i}
                        title={dm.name || "Unknown"}
                        detail={dm.title}
                        trailing={profile ? <ExternalIcon href={profile} label={`Open LinkedIn profile for ${dm.name || "decision maker"}`} /> : undefined}
                      />
                    )
                  })}
                </List>
              </section>
            )}

            {hiringSignals && hiringSignals.total_jobs > 0 && (
              <section className="space-y-2">
                <SectionHeading title="Hiring" />
                <p className="flex flex-wrap items-center gap-1.5 text-[0.8125rem]">
                  <span>{hiringSignals.total_jobs} open positions</span>
                  {hiringSignals.growth_signal && <span className="text-muted-foreground">· {String(hiringSignals.growth_signal).replace("_", " ")}</span>}
                  {hiringSignals.gtm_expansion && <Badge variant="outline">GTM</Badge>}
                  {hiringSignals.tech_hiring && <Badge variant="outline">Tech</Badge>}
                </p>
                {hiringSignals.roles?.length > 0 && (
                  <p className="text-[0.8125rem] text-muted-foreground">{hiringSignals.roles.join(", ")}</p>
                )}
              </section>
            )}

            <section className="space-y-2">
              <SectionHeading title="Notes" />
              <EditableCell value={lead.notes || ""} onSave={v => saveField("notes", v)} placeholder="Add note" className="min-h-[60px] text-sm" />
            </section>

            <LeafletMap
              query={[lead.address, lead.city, lead.state].filter(Boolean).join(", ")}
              fallbackQueries={[[lead.city, lead.state].filter(Boolean).join(", "), lead.city || ""]}
              show={!!(lead.city || lead.address)} label={lead.company}
            />
          </TabsContent>

          <TabsContent value="research" className="flex flex-col gap-8">
            <section className="space-y-2">
              {(researchContent || lead.description || lead.last_enriched_at) && (
                <SectionHeading
                  title="AI research"
                  action={lead.last_enriched_at ? <span className="text-xs text-muted-foreground">Enriched {new Date(lead.last_enriched_at).toLocaleDateString()}</span> : undefined}
                />
              )}
              {(researchContent || lead.description) ? (
                <div className="text-sm leading-relaxed">
                  <MarkdownContent content={researchContent || lead.description} />
                  {enriching === "web_research" && <span className="ml-0.5 inline-block h-4 w-2 animate-pulse bg-foreground/60" />}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{enriching === "web_research" ? "Researching…" : "Enrich → AI research"}</p>
              )}
            </section>
            {lead.yupcha_value_prop && (
              <section className="space-y-2">
                <SectionHeading title="Value proposition" />
                <MarkdownContent content={lead.yupcha_value_prop} className="text-sm text-muted-foreground" />
              </section>
            )}
            {lead.company_need && (
              <section className="space-y-2">
                <SectionHeading title="Company need" />
                <MarkdownContent content={lead.company_need} className="text-sm text-muted-foreground" />
              </section>
            )}
          </TabsContent>

          <TabsContent value="activity">
            {timeline.isLoading && <Skeleton className="h-28 w-full" />}
            {!!timeline.data?.items.length && (
              <List label="Activity">
                {timeline.data.items.map(item => (
                  <ListRow
                    key={item.id}
                    icon={item.kind === "signal" ? <Zap /> : item.kind === "audience" ? <Activity /> : item.kind === "activation" ? <Send /> : item.kind === "outreach" ? <Mail /> : <Sparkles />}
                    title={item.title}
                    detail={item.description || undefined}
                    meta={<>{item.status}<span>{new Date(item.occurred_at * 1000).toLocaleString()}</span></>}
                  />
                ))}
              </List>
            )}
            {!timeline.isLoading && !timeline.data?.items.length && <p className="py-4 text-[0.8125rem] text-muted-foreground">No activity yet</p>}
          </TabsContent>
        </Tabs>
      </PageContent>
    </div>
  )
}
