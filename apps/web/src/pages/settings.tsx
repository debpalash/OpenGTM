import { SectionDisclosure } from "@/components/section-disclosure"
import { copyText } from "@/lib/insecure-context"
import { AgentAccess } from "@/features/settings/agent-access"
import { Devices } from "@/features/settings/devices"
import { PageHeader, PageContent, ErrorState, List, ListRow, StatusBadge } from "@/design-system/patterns/workbench"
import { useConfirm } from "@/components/dialog-provider"
import { ProviderSummary } from "@/features/settings/provider-summary"
import { Group, Row, Actions } from "@/features/settings/settings-ui"
import { useState, useEffect } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "@/lib/notify"
import { ExternalLink, Loader2, Eye, EyeOff, RefreshCw, Download, Trash2, UserPlus, Copy } from "lucide-react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { NativeSelect } from "@/components/ui/native-select"
import {
  useSmtpStatus,
  useUpdateSmtp,
  useTestSmtp
} from "@/lib/automation-hooks"
import { Gate } from "@/components/gate"
import { useLeaveConfirmation } from "@/features/navigation/leave-guard-provider"
import { ProviderSettingsPanel } from "@/features/settings/provider-settings"
import { PushSettings, usePushState } from "@/features/settings/push-settings"

const SECTION_LABELS = {
  providers: "AI Providers",
  enrichment: "Enrichment",
  email: "Email",
  agents: "Agents",
  pipeline: "Pipeline",
  integrations: "Integrations",
  governance: "Governance",
  devices: "Devices",
  notifications: "Notifications"
}
const SECTIONS = Object.keys(SECTION_LABELS)

export default function SettingsPage() {
  const [params] = useSearchParams()
  const requested = params.get("tab") ?? ""
  const [section, setSection] = useState(SECTIONS.includes(requested) ? requested : "providers")
  // A link from an error or notification names the section to open.
  useEffect(() => { if (SECTIONS.includes(requested)) setSection(requested) }, [requested])
  const { request: confirmLeave } = useLeaveConfirmation()
  // Only on a phone whose server can deliver notifications.
  const phoneNotifications = usePushState().state.status !== "unavailable"
  const availableSections = Object.entries(SECTION_LABELS).filter(([id]) => id !== "notifications" || phoneNotifications)
  const activeSection = section === "notifications" && !phoneNotifications ? "providers" : section
  const changeSection = async (next: string) => {
    if (next === section) return
    if (await confirmLeave("Change settings section")) setSection(next)
  }

  return (
    <div className="workbench-page">
      <PageHeader title="Settings" />
      <PageContent>
        <Tabs className="settings-layout" orientation="vertical" value={activeSection} onValueChange={value => void changeSection(value)}>
          <NativeSelect
            aria-label="Settings section"
            value={activeSection}
            onChange={event => void changeSection(event.target.value)}
            className="settings-picker"
          >
            {availableSections.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </NativeSelect>
          <TabsList className="settings-nav" aria-label="Settings sections" variant="line">
            {availableSections.map(([id, label]) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}
          </TabsList>

          {phoneNotifications && <TabsContent value="notifications" className="settings-panel">
            <PushSettings />
          </TabsContent>}

          <TabsContent value="providers" className="settings-panel">
            <ProviderSettingsPanel />
          </TabsContent>

          <TabsContent value="enrichment" className="settings-panel">
            <EnrichmentProvidersTab />
          </TabsContent>

          <TabsContent value="devices" className="settings-panel">
            <Devices />
          </TabsContent>

          <TabsContent value="agents" className="settings-panel">
            <AgentAccess />
            <Group title="Workflows">
              <div className="flex flex-wrap gap-x-6 gap-y-1">
                <Link to="/workbooks" className="inline-flex min-h-8 items-center hover:underline">Workbooks</Link>
                <Link to="/automations" className="inline-flex min-h-8 items-center hover:underline">Automations</Link>
                <Link to="/watches" className="inline-flex min-h-8 items-center hover:underline">Watches</Link>
              </div>
            </Group>
          </TabsContent>

          <TabsContent value="pipeline" className="settings-panel">
            <EnrichmentPerfTab />
          </TabsContent>

          <TabsContent value="email" className="settings-panel">
            <SMTPConfigTab />
          </TabsContent>

          <TabsContent value="integrations" className="settings-panel">
            <IntegrationsTab />
          </TabsContent>

          <TabsContent value="governance" className="settings-panel">
            <GovernanceAuditTab />
          </TabsContent>
        </Tabs>
      </PageContent>
    </div>
  )
}

interface AuditEvent {
  id: string; actor_user_id: number | null; actor_role: string; method: string
  route: string; resource_path: string; response_status: number; outcome: string
  request_id: string; created_at: string
}

type RetentionCategory = "audit" | "signals" | "activation" | "audience_history" | "agent_results" | "outreach_history"
interface RetentionPolicy { enabled: boolean; legal_hold: boolean; retention_days: Record<RetentionCategory, number>; next_run_at: string | null }
interface RetentionRun { id: string; status: string; requested_by: string | null; deleted_counts: Record<string, number>; error: string | null; created_at: string }
const RETENTION_FIELDS: { key: RetentionCategory; label: string; min: number }[] = [
  { key: "audit", label: "Audit events", min: 90 },
  { key: "signals", label: "Signal observations", min: 30 },
  { key: "activation", label: "Activation deliveries", min: 30 },
  { key: "audience_history", label: "Audience membership changes", min: 30 },
  { key: "agent_results", label: "Agent playbook results", min: 30 },
  { key: "outreach_history", label: "Outreach email sends", min: 30 },
]

/** A beta feature says so; a supported one needs no label. */
const betaLabel = (maturity?: string) => maturity === "supported" ? undefined : <span className="provider-summary-meta">Beta</span>

function GovernanceAuditTab() {
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [maturity, setMaturity] = useState<Record<string, "beta" | "supported">>({})
  const [loading, setLoading] = useState(true)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const load = (cursor?: string) => {
    setLoading(true)
    const query = new URLSearchParams({ limit: "100" })
    if (cursor) query.set("cursor", cursor)
    fetch(`/api/governance/audit-events?${query}`).then(async response => {
      if (!response.ok) throw new Error(response.status === 403 ? "Workspace admin access is required" : `Could not load audit log (${response.status})`)
      return response.json()
    }).then(data => {
      const incoming: AuditEvent[] = data.events || []
      setEvents(current => cursor
        ? [...current, ...incoming.filter(event => !current.some(item => item.id === event.id))]
        : incoming)
      setNextCursor(data.next_cursor || null)
    }).catch(error => toast.error(error.message)).finally(() => setLoading(false))
  }
  useEffect(() => {
    load()
    fetch("/api/governance/capabilities")
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(data => setMaturity(Object.fromEntries((data.capabilities || []).map((item: { id: string; maturity: "beta" | "supported" }) => [item.id, item.maturity]))))
      .catch(() => setMaturity({}))
  }, [])
  const download = async () => {
    const response = await fetch("/api/governance/audit-events/export.csv")
    if (!response.ok) { toast.error(`Could not export audit log (${response.status})`); return }
    const url = URL.createObjectURL(await response.blob())
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "opengtm-audit-events.csv"; anchor.click(); URL.revokeObjectURL(url)
  }
  return <>
    <RetentionPolicyCard />
    <SsoPolicyCard badge={betaLabel(maturity.oidc_sso ?? "beta")} />
    <ScimProvisioningCard badge={betaLabel(maturity.scim_directory ?? "beta")} />
    <SectionDisclosure label="Member permissions"><WorkspaceAccessCard /></SectionDisclosure>
    <SectionDisclosure label="Audit log">
      <div className="mb-2 flex justify-end gap-2"><Button variant="outline" onClick={() => load()} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} /> Refresh</Button><Button variant="outline" onClick={download}><Download /> Export CSV</Button></div>
      <div className="max-h-[520px] overflow-auto"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-[var(--gtm-well)] text-muted-foreground"><tr><th className="p-2">Time</th><th className="p-2">Actor</th><th className="p-2">Action</th><th className="p-2">Resource</th><th className="p-2">Outcome</th><th className="p-2">Request ID</th></tr></thead><tbody>{events.map(event => <tr key={event.id}><td className="whitespace-nowrap p-2">{new Date(event.created_at).toLocaleString()}</td><td className="p-2">{event.actor_user_id ?? "system"} <span className="text-muted-foreground">({event.actor_role || "—"})</span></td><td className="p-2 font-mono">{event.method} {event.route}</td><td className="max-w-64 truncate p-2 font-mono text-muted-foreground">{event.resource_path}</td><td className="p-2">{event.outcome === "success" ? <span className="text-muted-foreground">{event.response_status}</span> : <StatusBadge tone="danger">{event.response_status} {event.outcome}</StatusBadge>}</td><td className="max-w-36 truncate p-2 font-mono text-muted-foreground" title={event.request_id}>{event.request_id}</td></tr>)}</tbody></table>{nextCursor && <div className="p-3 text-center"><Button variant="outline" disabled={loading} onClick={() => load(nextCursor)}>{loading && <RefreshCw className="animate-spin" />}Load older events</Button></div>}{!loading && !events.length && <p className="p-8 text-center text-muted-foreground">No workspace changes recorded yet.</p>}{loading && !events.length && <div className="p-3"><Skeleton className="h-28 w-full" /></div>}</div>
    </SectionDisclosure>
  </>
}

interface RbacPermission { key: string; label: string; description: string; default_roles: string[] }
interface RbacMember { user_id: number; username: string; role: string; overrides: Record<string, "allow" | "deny"> }

interface SsoPolicy { enabled: boolean; enforce_sso: boolean; owner_password_fallback: boolean; issuer: string; client_id: string; client_secret?: string; client_secret_configured: boolean; allowed_domains: string[]; auto_provision: boolean; default_role: "viewer" | "member" | "editor" }

function SsoPolicyCard({ badge }: { badge?: React.ReactNode }) {
  const [policy, setPolicy] = useState<SsoPolicy | null>(null)
  const [domains, setDomains] = useState("")
  const [saving, setSaving] = useState(false)
  useEffect(() => { fetch("/api/governance/sso").then(async response => { if (!response.ok) throw new Error("Could not load SSO policy"); return response.json() }).then(data => { setPolicy(data); setDomains((data.allowed_domains || []).join(", ")) }).catch(error => toast.error(error.message)) }, [])
  const save = async () => {
    if (!policy) return
    setSaving(true)
    try {
      const response = await fetch("/api/governance/sso", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...policy, allowed_domains: domains.split(",").map(item => item.trim()).filter(Boolean) }) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not save SSO policy")
      const data = await response.json(); setPolicy({ ...data, client_secret: "" }); setDomains((data.allowed_domains || []).join(", ")); toast.success("Saved")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save SSO policy") }
    finally { setSaving(false) }
  }
  if (!policy) return <Skeleton className="h-52 w-full" />
  return <Group title="Single sign-on" action={<>{badge}{policy.enforce_sso && <StatusBadge tone="accent">Required</StatusBadge>}</>}>
    <Row label="Enable SSO" htmlFor="sso-enabled"><input id="sso-enabled" type="checkbox" className="size-4" checked={policy.enabled} onChange={event => setPolicy({ ...policy, enabled: event.target.checked, enforce_sso: event.target.checked ? policy.enforce_sso : false })} /></Row>
    <Row label="Require for members" htmlFor="sso-enforce" hint="Owners can still sign in with a password."><input id="sso-enforce" type="checkbox" className="size-4" checked={policy.enforce_sso} disabled={!policy.enabled} onChange={event => setPolicy({ ...policy, enforce_sso: event.target.checked })} /></Row>
    <Row label="Issuer URL" htmlFor="sso-issuer" hint={<>Add the issuer host to <code>SSO_ALLOWED_ISSUER_HOSTS</code>. Callback: <code>/auth/sso/&lt;workspace-slug&gt;/callback</code></>}><Input id="sso-issuer" value={policy.issuer} onChange={event => setPolicy({ ...policy, issuer: event.target.value })} placeholder="https://id.example.com" /></Row>
    <Row label="Client ID" htmlFor="sso-client"><Input id="sso-client" value={policy.client_id} onChange={event => setPolicy({ ...policy, client_id: event.target.value })} /></Row>
    <Row label="Client secret" htmlFor="sso-secret"><Input id="sso-secret" type="password" value={policy.client_secret || ""} onChange={event => setPolicy({ ...policy, client_secret: event.target.value })} placeholder={policy.client_secret_configured ? "Saved — leave blank to keep" : "Required when enabled"} /></Row>
    <Row label="Allowed domains" htmlFor="sso-domains"><Input id="sso-domains" value={domains} onChange={event => setDomains(event.target.value)} placeholder="example.com, subsidiary.com" /></Row>
    <Row label="Create accounts on sign-in" htmlFor="sso-provision"><input id="sso-provision" type="checkbox" className="size-4" checked={policy.auto_provision} onChange={event => setPolicy({ ...policy, auto_provision: event.target.checked })} /></Row>
    <Row label="Default role" htmlFor="sso-role"><NativeSelect id="sso-role" aria-label="OIDC default role" value={policy.default_role} onChange={event => setPolicy({ ...policy, default_role: event.target.value as SsoPolicy["default_role"] })}><option value="viewer">Viewer</option><option value="member">Member</option><option value="editor">Editor</option></NativeSelect></Row>
    <Actions><Button onClick={save} disabled={saving}>{saving && <Loader2 className="animate-spin" />} Save</Button></Actions>
  </Group>
}

function ScimProvisioningCard({ badge }: { badge?: React.ReactNode }) {
  const confirm = useConfirm()
  const [status, setStatus] = useState<{ configured: boolean; base_path: string; token_prefix?: string; created_at?: number; expires_at?: number; last_used_at?: number; expired?: boolean } | null>(null)
  const [token, setToken] = useState("")
  const [busy, setBusy] = useState(false)
  const load = () => fetch("/api/governance/scim-token").then(async response => { if (!response.ok) throw new Error("Could not load SCIM configuration"); setStatus(await response.json()) })
  useEffect(() => { load().catch(error => toast.error(error.message)) }, [])
  const rotate = async () => { setBusy(true); try { const response = await fetch("/api/governance/scim-token", { method: "POST" }); if (!response.ok) throw new Error("Could not rotate SCIM token"); const data = await response.json(); setToken(data.token); await load(); toast.success("Token rotated") } catch (error) { toast.error(error instanceof Error ? error.message : "Could not rotate token") } finally { setBusy(false) } }
  const revoke = async () => { if (!await confirm({ title: "Revoke the SCIM token?", description: "Directory sync will stop immediately.", confirmLabel: "Revoke token", destructive: true })) return; setBusy(true); try { const response = await fetch("/api/governance/scim-token", { method: "DELETE" }); if (!response.ok) throw new Error("Could not revoke SCIM token"); setToken(""); await load(); toast.success("Token revoked") } catch (error) { toast.error(error instanceof Error ? error.message : "Could not revoke token") } finally { setBusy(false) } }
  if (!status) return <Skeleton className="h-40 w-full" />
  const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString()
  return <Group title="Directory sync (SCIM)" action={<>{badge}{status.expired && <StatusBadge tone="danger">Expired</StatusBadge>}</>}>
    <Row label="Base URL"><code className="settings-code">{window.location.origin}{status.base_path}</code></Row>
    {status.token_prefix && <Row label="Token" hint={<>Rotated {status.created_at ? date(status.created_at) : "—"}{status.expires_at ? ` · ${status.expired ? "expired" : "expires"} ${date(status.expires_at)}` : ""}{status.last_used_at ? ` · last used ${date(status.last_used_at)}` : " · never used"}</>}><code className="settings-code">{status.token_prefix}…</code></Row>}
    {token && <div className="settings-callout"><strong>Copy now. You won’t see this token again.</strong><div className="mt-2 flex gap-2"><Input aria-label="New SCIM bearer token" readOnly value={token} className="font-mono" /><Button aria-label="Copy SCIM token" size="icon" variant="outline" onClick={() => copyText(token).then(() => toast.success("Token copied"))}><Copy /></Button></div></div>}
    <Actions><Button variant={status.token_prefix ? "outline" : "default"} onClick={rotate} disabled={busy}>{busy && <Loader2 className="animate-spin" />}{status.configured ? "Rotate token" : status.expired ? "Replace expired token" : "Create token"}</Button>{status.token_prefix && <Button variant="ghost" className="text-destructive" onClick={revoke} disabled={busy}>Revoke</Button>}</Actions>
  </Group>
}

function WorkspaceAccessCard() {
  const confirm = useConfirm()
  const [data, setData] = useState<{ permissions: RbacPermission[]; members: RbacMember[] } | null>(null)
  const [saving, setSaving] = useState("")
  const [username, setUsername] = useState("")
  const [newRole, setNewRole] = useState("viewer")
  const load = () => fetch("/api/governance/rbac").then(async response => {
    if (!response.ok) throw new Error(response.status === 403 ? "Workspace admin access is required" : "Could not load access policy")
    setData(await response.json())
  })
  useEffect(() => { load().catch(error => toast.error(error.message)) }, [])
  const update = async (member: RbacMember, permission: RbacPermission, effect: string) => {
    const key = `${member.user_id}:${permission.key}`; setSaving(key)
    try {
      const response = await fetch(`/api/governance/rbac/${member.user_id}/${permission.key}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ effect: effect === "default" ? null : effect }) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not update permission")
      await load(); toast.success(`${permission.label} updated for ${member.username}`)
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not update permission") }
    finally { setSaving("") }
  }
  const addMember = async () => {
    if (!username.trim()) return
    setSaving("add")
    try {
      const response = await fetch("/api/governance/members", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: username.trim(), role: newRole }) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not add member")
      setUsername(""); await load(); toast.success("Member added")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not add member") }
    finally { setSaving("") }
  }
  const changeRole = async (member: RbacMember, role: string) => {
    setSaving(`role:${member.user_id}`)
    try {
      const response = await fetch(`/api/governance/members/${member.user_id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not update role")
      await load(); toast.success(`${member.username} is now ${role}`)
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not update role") }
    finally { setSaving("") }
  }
  const removeMember = async (member: RbacMember) => {
    if (!await confirm({ title: `Remove ${member.username} from this workspace?`, confirmLabel: "Remove member", destructive: true })) return
    setSaving(`remove:${member.user_id}`)
    try {
      const response = await fetch(`/api/governance/members/${member.user_id}`, { method: "DELETE" })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not remove member")
      await load(); toast.success(`${member.username} removed`)
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove member") }
    finally { setSaving("") }
  }
  if (!data) return <Skeleton className="h-64 w-full" />
  return <div className="space-y-3">
    <div className="flex flex-col gap-2 sm:flex-row"><Input aria-label="Username to add" placeholder="Existing username" value={username} onChange={event => setUsername(event.target.value)} onKeyDown={event => { if (event.key === "Enter") addMember() }} /><NativeSelect aria-label="New member role" value={newRole} onChange={event => setNewRole(event.target.value)} className="shrink-0"><option value="viewer">Viewer</option><option value="member">Member</option><option value="editor">Editor</option><option value="admin">Admin</option></NativeSelect><Button onClick={addMember} disabled={!username.trim() || saving === "add"}>{saving === "add" ? <Loader2 className="animate-spin" /> : <UserPlus />} Add member</Button></div>
    <p className="settings-hint">Owners always have full access.</p>
    <div className="overflow-x-auto"><table className="w-full min-w-[980px] text-left text-xs"><thead className="bg-[var(--gtm-well)]"><tr><th className="p-2">Member</th>{data.permissions.map(permission => <th key={permission.key} className="p-2"><span className="block">{permission.label}</span><span className="font-normal text-xs text-muted-foreground">{permission.default_roles.join(", ")}</span></th>)}</tr></thead><tbody>{data.members.map(member => <tr key={member.user_id}><td className="p-2"><span className="block font-medium">{member.username}</span><div className="mt-1 flex items-center gap-1">{member.role === "owner" ? <span className="text-muted-foreground">owner</span> : <><NativeSelect size="sm" aria-label={`Role for ${member.username}`} value={member.role} disabled={saving === `role:${member.user_id}`} onChange={event => changeRole(member, event.target.value)}><option value="viewer">Viewer</option><option value="member">Member</option><option value="editor">Editor</option><option value="admin">Admin</option></NativeSelect><Button aria-label={`Remove ${member.username}`} title={`Remove ${member.username}`} size="icon" variant="ghost" className="size-7 text-destructive" disabled={saving === `remove:${member.user_id}`} onClick={() => removeMember(member)}><Trash2 className="size-3" /></Button></>}</div></td>{data.permissions.map(permission => { const value = member.overrides[permission.key] || "default"; const key = `${member.user_id}:${permission.key}`; return <td key={permission.key} className="p-1"><NativeSelect size="sm" className="w-full" aria-label={`${permission.label} for ${member.username}`} title={permission.description} value={value} disabled={member.role === "owner" || saving === key} onChange={event => update(member, permission, event.target.value)} selectClassName={value === "deny" ? "text-destructive" : value === "allow" ? "text-[var(--t-color-green11)]" : ""}><option value="default">Role default</option><option value="allow">Allow</option><option value="deny">Deny</option></NativeSelect></td>})}</tr>)}</tbody></table></div>
  </div>
}

function RetentionPolicyCard() {
  const [policy, setPolicy] = useState<RetentionPolicy | null>(null)
  const [runs, setRuns] = useState<RetentionRun[]>([])
  const [runsNextCursor, setRunsNextCursor] = useState<string | null>(null)
  const [loadingRunsMore, setLoadingRunsMore] = useState(false)
  const [preview, setPreview] = useState<Record<string, number> | null>(null)
  const [confirmation, setConfirmation] = useState("")
  const [busy, setBusy] = useState("")

  const load = async () => {
    const [policyResponse, runsResponse] = await Promise.all([
      fetch("/api/governance/retention"), fetch("/api/governance/retention/runs"),
    ])
    if (!policyResponse.ok || !runsResponse.ok) throw new Error(policyResponse.status === 403 ? "Workspace admin access is required" : "Could not load retention policy")
    const runPage = await runsResponse.json()
    setPolicy(await policyResponse.json()); setRuns(runPage.runs || []); setRunsNextCursor(runPage.next_cursor || null)
  }
  useEffect(() => { load().catch(error => toast.error(error.message)) }, [])

  const save = async () => {
    if (!policy) return
    setBusy("save")
    try {
      const response = await fetch("/api/governance/retention", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(policy) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not save retention policy")
      setPolicy(await response.json()); setPreview(null); toast.success("Saved")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save retention policy") }
    finally { setBusy("") }
  }
  const inspect = async () => {
    setBusy("preview")
    try {
      const response = await fetch("/api/governance/retention/preview", { method: "POST" })
      if (!response.ok) throw new Error("Could not preview expired records")
      setPreview((await response.json()).expired_counts)
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not preview expired records") }
    finally { setBusy("") }
  }
  const enforce = async () => {
    setBusy("enforce")
    try {
      const response = await fetch("/api/governance/retention/enforce", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmation }) })
      if (!response.ok) throw new Error((await response.json()).detail || "Could not start retention run")
      const run = await response.json(); setRuns(current => [run, ...current]); setConfirmation(""); toast.success("Purge queued")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not start retention run") }
    finally { setBusy("") }
  }
  const loadOlderRuns = async () => {
    if (!runsNextCursor) return
    setLoadingRunsMore(true)
    try {
      const query = new URLSearchParams({ cursor: runsNextCursor })
      const response = await fetch(`/api/governance/retention/runs?${query}`)
      if (!response.ok) throw new Error("Could not load retention history")
      const page = await response.json()
      setRuns(current => [...current, ...(page.runs || []).filter((run: RetentionRun) => !current.some(item => item.id === run.id))])
      setRunsNextCursor(page.next_cursor || null)
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not load retention history") }
    finally { setLoadingRunsMore(false) }
  }
  if (!policy) return <Group title="Data retention"><Skeleton className="h-24 w-full" /></Group>
  const expiredTotal = Object.values(preview || {}).reduce((sum, count) => sum + count, 0)
  return <Group title="Data retention" action={policy.legal_hold ? <StatusBadge tone="danger">Legal hold</StatusBadge> : undefined}>
    <Row label="Purge daily" htmlFor="retention-enabled" hint={policy.next_run_at ? `Next run ${new Date(policy.next_run_at).toLocaleString()}` : undefined}><input id="retention-enabled" type="checkbox" className="size-4" checked={policy.enabled} onChange={event => setPolicy({ ...policy, enabled: event.target.checked })} /></Row>
    <Row label="Legal hold" htmlFor="retention-hold" hint="Blocks scheduled and manual purges."><input id="retention-hold" type="checkbox" className="size-4" checked={policy.legal_hold} onChange={event => setPolicy({ ...policy, legal_hold: event.target.checked })} /></Row>
    {RETENTION_FIELDS.map(field => <Row key={field.key} label={field.label} htmlFor={`retention-${field.key}`}><div className="flex items-center gap-2"><Input id={`retention-${field.key}`} className="w-24" type="number" min={field.min} max={3650} value={policy.retention_days[field.key]} onChange={event => setPolicy({ ...policy, retention_days: { ...policy.retention_days, [field.key]: Number(event.target.value) } })} /><span className="settings-hint">days, min {field.min}</span></div></Row>)}
    <Actions><Button onClick={save} disabled={!!busy}>{busy === "save" && <Loader2 className="animate-spin" />} Save</Button><Button variant="outline" onClick={inspect} disabled={!!busy}>{busy === "preview" ? <Loader2 className="animate-spin" /> : <Eye />} Preview expired data</Button></Actions>
    {preview && <div className="settings-callout space-y-3"><p><strong>{expiredTotal.toLocaleString()} records</strong> match the saved policy. Preview deletes nothing.</p><p className="settings-hint">{RETENTION_FIELDS.map(field => `${field.label}: ${(preview[field.key] || 0).toLocaleString()}`).join(" · ")}</p><div className="flex flex-col gap-2 sm:flex-row"><Input aria-label="Purge confirmation" placeholder="Type PURGE EXPIRED DATA" value={confirmation} onChange={event => setConfirmation(event.target.value)} className="font-mono" /><Button variant="destructive" onClick={enforce} disabled={confirmation !== "PURGE EXPIRED DATA" || policy.legal_hold || !!busy || expiredTotal === 0}>{busy === "enforce" ? <Loader2 className="animate-spin" /> : <Trash2 />} Purge expired data</Button></div></div>}
    {!!runs.length && <><h3 className="settings-hint mt-2">Purge history</h3><div className="max-h-72 overflow-y-auto"><List label="Enforcement runs">{runs.map(run => <ListRow key={run.id} title={`${new Date(run.created_at).toLocaleString()} · ${Object.values(run.deleted_counts || {}).reduce((sum, count) => sum + count, 0).toLocaleString()} deleted`} meta={run.status === "failed" ? <StatusBadge tone="danger">Failed</StatusBadge> : undefined} />)}</List>{runsNextCursor && <Button variant="ghost" disabled={loadingRunsMore} onClick={loadOlderRuns}>{loadingRunsMore && <Loader2 className="animate-spin" />}Load older runs</Button>}</div></>}
  </Group>
}

// ── Enrichment Performance Tab ───────────────────────────────────

interface EnrichmentPerf {
  row_concurrency: number
  provider_workers: number
  provider_timeout: number
  max_providers: number
  retry_passes: number
}

const PERF_FIELDS: { key: keyof EnrichmentPerf; label: string; hint?: string; min: number; max: number }[] = [
  { key: "row_concurrency", label: "Parallel rows", hint: "More rows use more memory.", min: 1, max: 64 },
  { key: "provider_workers", label: "Provider workers", min: 1, max: 64 },
  { key: "provider_timeout", label: "Timeout (seconds)", min: 3, max: 120 },
  { key: "max_providers", label: "Providers per cell", hint: "0 uses all providers.", min: 0, max: 20 },
  { key: "retry_passes", label: "Retries", min: 0, max: 5 },
]

async function readPerf(response: Response): Promise<EnrichmentPerf> {
  if (!response.ok) throw new Error()
  const values = await response.json()
  const result = {} as EnrichmentPerf
  for (const { key } of PERF_FIELDS) {
    if (!Number.isFinite(values?.[key])) throw new Error()
    result[key] = values[key]
  }
  return result
}

function EnrichmentPerfTab() {
  const [perf, setPerf] = useState<EnrichmentPerf | null>(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  const load = () => {
    setFailed(false)
    fetch("/api/settings/enrichment-perf")
      .then(readPerf)
      .then(setPerf)
      .catch(() => setFailed(true))
  }
  useEffect(load, [])

  async function save() {
    if (!perf || saving) return
    setSaving(true)
    try {
      const res = await fetch("/api/settings/enrichment-perf", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(perf),
      })
      setPerf(await readPerf(res))
      toast.success("Saved for the next run")
    } catch { toast.error("Failed to save") }
    finally { setSaving(false) }
  }

  if (failed) return <ErrorState title="Could not load pipeline settings" retry={load} />
  if (!perf) return <Skeleton className="h-40 w-full" />

  return (
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={saving} className="min-w-0">
        {PERF_FIELDS.map(f => (
          <Row key={f.key} label={f.label} htmlFor={`config-${f.key}`} hint={f.hint} hintId={`hint-${f.key}`}>
            <Input id={`config-${f.key}`} className="!w-24" type="number" required
              aria-describedby={f.hint ? `hint-${f.key}` : undefined}
              min={f.min} max={f.max} value={perf[f.key]}
              onChange={e => setPerf({ ...perf, [f.key]: Number(e.target.value) })}
            />
          </Row>
        ))}
      </fieldset>
      <Actions><Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button></Actions>
    </form>
  )
}

// ── Enrichment Providers Tab ─────────────────────────────────────

interface EnrichmentProvider {
  id: string
  name: string
  icon: string
  capability: string
  configured: boolean
  api_key_masked: string
  free_tier: string
  docs_url: string
}

function EnrichmentProvidersTab() {
  const [providers, setProviders] = useState<EnrichmentProvider[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const fetchProviders = async () => {
    setFailed(false)
    try {
      const res = await fetch("/api/settings/enrichment-providers")
      if (!res.ok) throw new Error()
      const data = await res.json()
      if (!Array.isArray(data?.providers)) throw new Error()
      setProviders(data.providers)
    } catch { setFailed(true) }
    setLoading(false)
  }

  useEffect(() => { fetchProviders() }, [])

  return (
    <>
      {failed && <ErrorState title="Could not load enrichment providers" retry={() => void fetchProviders()} />}
      {!failed && !loading && !providers.length && <p className="settings-hint">No enrichment providers</p>}
      {loading ? (
        <div className="provider-list">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-11" />)}
        </div>
      ) : (
        <div className="provider-list">
          {providers.map(p => (
            <EnrichmentProviderCard key={p.id} provider={p} onSaved={fetchProviders} />
          ))}
        </div>
      )}
    </>
  )
}

function EnrichmentProviderCard({ provider, onSaved }: { provider: EnrichmentProvider; onSaved: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [apiKey, setApiKey] = useState("")
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    if (saving || !apiKey.trim()) return
    setSaving(true)
    try {
      const res = await fetch(`/api/settings/enrichment-providers/${provider.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: apiKey }),
      })
      if (!res.ok) throw new Error("Key update failed")
      toast.success(`${provider.name} saved`)
      setShowKey(false)
      setApiKey("")
      onSaved()
    } catch {
      toast.error("Failed to save")
    }
    setSaving(false)
  }

  return (
    <div className="provider-settings-card">
      <ProviderSummary name={provider.name} icon={provider.icon} configured={provider.configured}
        detail={[provider.capability, provider.free_tier].filter(Boolean).join(" · ")}
        dirty={Boolean(apiKey)} expanded={expanded} editor={`enrichment-${provider.id}-editor`}
        onToggle={() => { setShowKey(false); setExpanded(!expanded) }} />
      <div id={`enrichment-${provider.id}-editor`} hidden={!expanded} className="provider-editor">
        <Row label="API key" htmlFor={`provider-${provider.id}-key`}>
          <div className="settings-inline">
            <Input
              id={`provider-${provider.id}-key`} type={showKey ? "text" : "password"}
              placeholder={provider.api_key_masked}
              autoComplete="new-password" disabled={saving}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="font-mono text-xs"
            />
            <Button variant="ghost" size="icon-sm" aria-label={`${showKey ? "Hide" : "Show"} ${provider.name} API key`} onClick={() => setShowKey(!showKey)}>
              {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
        </Row>
        <Actions>
          <Button onClick={handleSave} disabled={saving || !apiKey.trim()}>
            {saving ? <Loader2 className="animate-spin" /> : "Save"}
          </Button>
          <a href={provider.docs_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[0.8125rem] text-muted-foreground hover:underline">
            Docs <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </Actions>
      </div>
    </div>
  )
}

// ── Integrations Tab (output destinations) ───────────────────────
interface IntegrationField {
  key: string; label: string; secret: boolean; placeholder: string
  set: boolean; value: string; masked: string
}
interface Integration {
  id: string; name: string; icon: string; description: string
  connected: boolean; fields: IntegrationField[]
}

function IntegrationsTab() {
  const [integrations, setIntegrations] = useState<Integration[]>([])
  const [loading, setLoading] = useState(true)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const load = () => {
    setFailed(false)
    fetch("/api/settings/integrations")
      .then(r => { if (!r.ok) throw new Error(); return r.json() })
      .then(d => {
        if (!Array.isArray(d?.integrations)) throw new Error()
        if (d.integrations.some((it: Integration) => !Array.isArray(it?.fields))) throw new Error()
        setIntegrations(d.integrations)
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const save = async (it: Integration) => {
    setSavingId(it.id)
    try {
      const values: Record<string, string> = {}
      for (const f of it.fields) {
        const v = edits[f.key] ?? (f.secret ? "" : f.value)
        if (v !== undefined && v !== "") values[f.key] = v
      }
      const res = await fetch(`/api/settings/integrations/${it.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      })
      if (!res.ok) throw new Error()
      toast.success(`${it.name} saved`)
      // Reset only the saved integration. Keep drafts in the other rows.
      setEdits(prev => {
        const n = { ...prev }
        for (const f of it.fields) delete n[f.key]
        return n
      })
      load()
    } catch {
      toast.error(`Failed to save ${it.name}`)
    } finally {
      setSavingId(null)
    }
  }

  if (loading) return <Skeleton className="h-40 w-full" />

  return (
    <div>
      {failed && <ErrorState title="Could not load integrations" retry={load} />}
      {!failed && !integrations.length && <p className="settings-hint">No integrations available</p>}
      <div className="provider-list">
        {integrations.map(it => (
          <div key={it.id} className="provider-settings-card">
            <ProviderSummary name={it.name} icon={it.icon} configured={it.connected} detail={it.description || undefined}
              dirty={it.fields.some(f => edits[f.key] !== undefined)} expanded={open === it.id} editor={`integration-${it.id}-editor`}
              onToggle={() => setOpen(open === it.id ? null : it.id)} />
            <fieldset id={`integration-${it.id}-editor`} hidden={open !== it.id} className="provider-editor min-w-0" disabled={savingId !== null}>
              {it.fields.map(f => (
                <Row key={f.key} label={f.label} htmlFor={`integration-${it.id}-${f.key}`}
                  hint={f.set && f.secret ? `Saved ${f.masked}` : undefined}>
                  <Input id={`integration-${it.id}-${f.key}`}
                    type={f.secret ? "password" : "text"}
                    value={edits[f.key] ?? (f.secret ? "" : f.value)}
                    placeholder={f.set && f.secret ? "Leave blank to keep" : f.placeholder}
                    onChange={e => setEdits(prev => ({ ...prev, [f.key]: e.target.value }))}
                  />
                </Row>
              ))}
              <Actions>
                <Button onClick={() => save(it)} disabled={savingId === it.id}>
                  {savingId === it.id ? "Saving…" : "Save"}
                </Button>
              </Actions>
            </fieldset>
          </div>
        ))}
      </div>
    </div>
  )
}

function SMTPConfigTab() {
  // Rewired onto the scaffold React Query hooks (spec §1.1 / §10). Status reads
  // through useSmtpStatus; save/test go through useUpdateSmtp/useTestSmtp which
  // route 403 (admin-only) + 400 errors through the shared ApiError mapper.
  const status = useSmtpStatus()
  const update = useUpdateSmtp({ onSuccess: () => { toast.success("Saved"); setPassword("") } })
  const test = useTestSmtp({ onSuccess: () => toast.success(`Test email sent to ${testEmail}`) })

  const [host, setHost] = useState("")
  const [port, setPort] = useState("587")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [fromName, setFromName] = useState("OpenGTM")
  const [footer, setFooter] = useState("")
  const [maxPerHour, setMaxPerHour] = useState("50")
  const [testEmail, setTestEmail] = useState("")
  // Seed inputs from the loaded status exactly once per loaded payload.
  const [seeded, setSeeded] = useState(false)

  const configured = status.data?.configured ?? false

  useEffect(() => {
    if (seeded || !status.data) return
    const d = status.data
    if (d.host) setHost(d.host)
    if (d.email) setEmail(d.email)
    if (d.from_name) setFromName(d.from_name)
    if (d.footer) setFooter(d.footer)
    if (d.port) setPort(String(d.port))
    if (d.max_per_hour) setMaxPerHour(String(d.max_per_hour))
    setSeeded(true)
  }, [status.data, seeded])

  const handleSave = () => {
    update.mutate({
      smtp_host: host,
      smtp_port: parseInt(port),
      smtp_email: email,
      ...(password && { smtp_password: password }),
      smtp_from_name: fromName,
      ...(footer.trim() && { outreach_footer: footer.trim() }),
      smtp_max_per_hour: parseInt(maxPerHour),
    })
  }

  const handleTest = () => {
    if (!testEmail) { toast.error("Enter test email address"); return }
    test.mutate(testEmail)
  }

  const saving = update.isPending
  const testing = test.isPending

  if (status.isPending) return <Skeleton className="h-40 w-full" />
  if (status.isError && !status.data) {
    return <ErrorState title="Could not load email settings" retry={() => void status.refetch()} />
  }
  return (
    <>
      <Group>
        <Row label="SMTP host" htmlFor="smtp-host">
          <Input id="smtp-host" placeholder="smtp.gmail.com" value={host} onChange={(e) => setHost(e.target.value)} />
        </Row>
        <Row label="Port" htmlFor="smtp-port">
          <Input id="smtp-port" className="!w-24" placeholder="587" value={port} onChange={(e) => setPort(e.target.value)} />
        </Row>
        <Row label="Email" htmlFor="smtp-email">
          <Input id="smtp-email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Row>
        <Row label="SMTP password" htmlFor="smtp-password">
          <Input id="smtp-password" type="password" placeholder={configured ? "••••••••" : undefined}
            value={password} onChange={(e) => setPassword(e.target.value)} className="font-mono" />
        </Row>
        <Row label="Sender name" htmlFor="smtp-name">
          <Input id="smtp-name" placeholder="OpenGTM" value={fromName} onChange={(e) => setFromName(e.target.value)} />
        </Row>
        <Row label="Emails per hour" htmlFor="smtp-limit">
          <Input id="smtp-limit" className="!w-24" type="number" placeholder="50" value={maxPerHour} onChange={(e) => setMaxPerHour(e.target.value)} />
        </Row>
        <Row label="Mailing address" htmlFor="smtp-footer">
          <Input id="smtp-footer" value={footer} maxLength={500} placeholder="Shown in outreach emails"
            onChange={(e) => setFooter(e.target.value)} />
        </Row>
        <Actions>
          <Gate need="admin">
            <Button onClick={handleSave} disabled={saving || !host || !email}>
              {saving && <Loader2 className="animate-spin" />}
              Save
            </Button>
          </Gate>
        </Actions>
      </Group>

      {configured && <Group>
        <Row label="Send a test email" htmlFor="smtp-test">
          <div className="settings-inline">
            <Input id="smtp-test" placeholder="test@example.com" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} />
            <Gate need="admin">
              <Button variant="outline" onClick={handleTest} disabled={testing || !configured}>
                {testing && <Loader2 className="animate-spin" />}
                Send
              </Button>
            </Gate>
          </div>
        </Row>
      </Group>}
    </>
  )
}
