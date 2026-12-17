import { Link } from "react-router-dom"
import { useRole } from "@/lib/automation-hooks"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FindPeopleDialog } from "@/components/records/find-people-dialog"
import { getActiveWorkspace } from "@/lib/auth"
import { copyText } from "@/lib/insecure-context"
import { toast } from "@/lib/notify"
import { recordAPI, type SharedRecord } from "@/lib/records"
import { factText, recordLocation, safeExternalURL } from "./collection/facts"
import { websiteObservation } from "./company-mark"

const publicDemo = import.meta.env.VITE_PUBLIC_DEMO === "true"

type Activity = { people: number; with_email: number; signals: { title: string; source_url: string; at: string }[]; activity: { subject: string; to_email: string; event: string; at: string }[] }

function corporateParents(fields: Record<string,unknown>) {
  let tree = fields.corporate_hierarchy
  if (typeof tree === "string") { try { tree = JSON.parse(tree) } catch { tree = null } }
  const hierarchy = tree && typeof tree === "object" ? tree as Record<string,unknown> : {}
  return ["direct_parent","ultimate_parent"].map(key => {
    const raw = hierarchy[key]
    const parent = raw && typeof raw === "object" ? raw as Record<string,unknown> : {}
    const direct = key === "direct_parent"
    const lei = factText(parent.lei || fields[direct ? "parent_lei" : "ultimate_parent_lei"])
    return { label: direct ? "Parent" : "Ultimate parent", name: factText(parent.legal_name || fields[direct ? "parent_company" : "ultimate_parent_name"]), lei }
  }).filter(parent => parent.name || parent.lei)
}

function Evidence({ value, label }: { value: unknown; label: string }) {
  const href = safeExternalURL(factText(value))
  return href ? <a className="record-external-link" href={href} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight aria-hidden="true" /></a> : null
}

type DomainCheck = { domain: string; dns_lookup_url?: string; rdap_source_url?: string; checked_at?: string; rdap?: { registrar?: string; registration_date?: string }; dns?: { mx_records?: string[]; ns_records?: string[] } }

function DomainDetails({record,readOnly,onChanged}:{record:SharedRecord;readOnly:boolean;onChanged:()=>void}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState("")
  const domain = factText(record.fields.domain)
  const saved = record.fields.domain_check as DomainCheck | undefined
  const result = saved?.domain === domain ? saved : undefined
  async function lookup() {
    setBusy(true)
    setError("")
    try {
      const data = await recordAPI<DomainCheck>("leads/domain-intel",{domain})
      await recordAPI(`records/company/${encodeURIComponent(record.id)}`, {version:record.version,company:{domain_check:{...data, dns_lookup_url:"https://dns.google/resolve?name="+encodeURIComponent(domain)+"&type=NS", checked_at:new Date().toISOString()}}},"PATCH")
      onChanged()
    } catch (e) {setError(e instanceof Error ? e.message : "Domain lookup failed")}
    finally {setBusy(false)}
  }
  return <details><summary>Domain registration and DNS</summary>
    {result && <dl>{[["Registrar",result.rdap?.registrar],["Registered",result.rdap?.registration_date],["Mail servers",factText(result.dns?.mx_records) || (Array.isArray(result.dns?.mx_records) ? "No MX records" : "")],["Nameservers",factText(result.dns?.ns_records)],["Checked",result.checked_at?.slice(0,10)]].map(([label,v]) => <div key={label}><dt>{label}</dt><dd>{v || "Unavailable"}</dd></div>)}</dl>}
    <div className="profile-actions"><Evidence value={result?.dns_lookup_url} label="DNS lookup" /><Evidence value={result?.rdap_source_url} label="Registry response" />
    {!publicDemo && <Button size="sm" variant="outline" disabled={readOnly || busy || !domain} onClick={() => void lookup()}>{busy ? "Looking up domain…" : "Look up domain"}</Button>}</div>{error && <p role="alert">{error}</p>}
  </details>
}

export function CompanyProfile({ record, readOnly, onChanged, onPeople }: { record: SharedRecord; readOnly: boolean; onChanged: () => void; onPeople: () => void }) {
  const { canAdmin } = useRole()
  const workspace = getActiveWorkspace()
  const f = record.fields
  const site = websiteObservation(f)
  const parents = corporateParents(f)
  const [finding, setFinding] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState("")
  const activity = useQuery({
    enabled: !publicDemo,
    queryKey: ["company-outreach", getActiveWorkspace(), record.id],
    queryFn: ({ signal }) => recordAPI<Activity>(`records/company/${encodeURIComponent(record.id)}/outreach`, undefined, "GET", signal),
  })
  async function check() {
    setChecking(true)
    setCheckError("")
    try {
      await recordAPI(`records/company/${encodeURIComponent(record.id)}/check-website`, {})
      onChanged()
    } catch (error) { setCheckError(error instanceof Error ? error.message : "Website check failed") }
    finally { setChecking(false) }
  }
  const brief = factText(f.outreach_draft) && <details open={publicDemo || undefined}><summary>Outreach brief</summary>
    <dl>{[["Business units", f.business_units], ["Roles to research", f.target_roles], ["Fit hypothesis", f.fit_hypothesis], ["Timing signal", f.why_now || "Unconfirmed"], ["Draft", f.outreach_draft]].map(([label, value]) => <div key={String(label)}><dt>{String(label)}</dt><dd>{factText(value)}</dd></div>)}</dl>
    <div className="profile-actions"><Evidence value={f.research_source_url} label="Research source" />{factText(f.research_checked_at)}
    <Button size="sm" variant="outline" onClick={async () => { if (await copyText(factText(f.outreach_draft))) toast.success("Draft copied"); else toast.error("Copy failed") }}>Copy draft</Button></div>
  </details>
  return <section className="company-profile" aria-label="Company profile">
    {factText(f.description) && <p>{factText(f.description)}</p>}
    <div className="profile-summary">{[recordLocation(record), factText(f.industry), typeof f.employee_count_exact === "number" ? f.employee_count_exact.toLocaleString() + " employees" : ""].filter(Boolean).join(" · ")}</div>
    {!publicDemo && [f.account_owner, f.next_action].some(v => factText(v)) && <div className="profile-next">{[factText(f.account_owner), factText(f.next_action)].filter(Boolean).join(" · ")}</div>}
    <div className="profile-actions">
      <Evidence value={f.website} label="Website" /><Evidence value={f.source_url} label="Company source" />
      {!publicDemo && <Button size="sm" variant="outline" disabled={readOnly} onClick={() => setFinding(true)}>Find contacts</Button>}
      {(publicDemo || !readOnly) && canAdmin && workspace && <Link className="record-external-link"
        to={{ pathname: "/outreach", search: "?" + new URLSearchParams({ company: record.id, workspace }) }}>
        Draft outreach <ArrowUpRight aria-hidden="true" /></Link>}
      {activity.data && <Button size="sm" variant="ghost" className="-ml-2" onClick={onPeople}>{activity.data.people} linked · {activity.data.with_email} with email</Button>}
    </div>
    {activity.isError && <button onClick={() => void activity.refetch()}>Retry outreach history</button>}
    {publicDemo && brief}
    {(parents.length > 0 || factText(f.business_units)) && <details><summary>Company relationships</summary>
      <dl>{parents.map(parent => <div key={parent.label}><dt>{parent.label}</dt><dd>
        {parent.name && <Link to={`/companies?q=${encodeURIComponent(parent.name)}`}>{parent.name}</Link>}{" "}
        {/^[A-Z0-9]{20}$/.test(parent.lei) && <Evidence value={`https://api.gleif.org/api/v1/lei-records/${parent.lei}`} label={parent.lei} />}
      </dd></div>)}{factText(f.business_units) && <div><dt>Business units</dt><dd>{factText(f.business_units)}</dd></div>}</dl>
      <Evidence value={f.research_source_url || f.parent_source_url} label="Relationship source" /></details>}
    {(factText(f.why_now) || !!activity.data?.signals.length) && <details><summary>Timing signals</summary>
      {factText(f.why_now) && <p>{factText(f.why_now)} · {factText(f.why_now_date)} <Evidence value={f.why_now_source_url} label="Source" /></p>}
      {activity.data?.signals.map((event,i) => <p key={i}>{event.title} · {new Date(event.at).toLocaleDateString()} <Evidence value={event.source_url} label="Source" /></p>)}</details>}
    <details><summary>Website details</summary>
      <dl>{[["Registered domain", site.registered_domain || f.domain], ["Website host", site.website_host], ["Page title", site.website_title], ["Page description", site.website_description], ["Last check", [factText(site.website_check), factText(site.website_checked_at)].filter(Boolean).join(" · ")]].map(([label, value]) => factText(value) && <div key={String(label)}><dt>{String(label)}</dt><dd>{factText(value)}</dd></div>)}</dl>
      <div className="profile-actions"><Evidence value={site.website_final_url} label="Resolved page" /><Evidence value={site.website_canonical_url} label="Canonical page" /><Evidence value={site.favicon_source_url} label="Logo source" />
      {!publicDemo && <Button size="sm" variant="outline" disabled={checking || readOnly || !(f.website || f.domain)} onClick={() => void check()}>{checking ? "Checking…" : "Check website"}</Button>}</div>
      {checkError && <p role="alert">{checkError}</p>}
    </details>
    <DomainDetails record={record} readOnly={readOnly} onChanged={onChanged} />
    {!publicDemo && brief}
    {!!activity.data?.activity.length && <details><summary>Outreach activity</summary><ul>{activity.data.activity.map((a,i) => <li key={i}><strong>{a.event}</strong> · {a.subject}<br/>{a.to_email} · {new Date(a.at).toLocaleString()}</li>)}</ul></details>}
    {finding && <FindPeopleDialog ids={[record.id]} initialTitles={factText(f.target_roles)} onClose={() => setFinding(false)} />}
  </section>
}
