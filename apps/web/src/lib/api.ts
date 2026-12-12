import { validateDestinationCatalog } from "@/features/activation/destination-catalog"
import { validateAnalytics } from "./analytics-contract"
import { validateDestinationList } from "@/features/activation/destination-client"
import { getToken, getActiveWorkspace } from "./auth"
import { downloadData } from "./records"

const API_BASE = ""

export interface Lead {
  id: number
  company: string
  website: string
  email: string
  email_confidence: string
  email_provider: string
  phone: string
  phone_provider: string
  contact_person: string
  contact_title: string
  city: string
  state: string
  address: string
  specialization: string
  company_size: string
  employee_count_exact: number
  description: string
  revenue_range: string
  founded_year: string
  industry_tags: string
  technologies: string
  funding_stage: string
  linkedin_url: string
  twitter_url: string
  facebook_url: string
  secondary_emails: string
  secondary_phones: string
  decision_makers: string
  glassdoor_rating: string
  hiring_signals: string
  enrichment_attempts: number
  enrichment_waterfall: string
  source: string
  source_url: string
  collection_job_id: string
  workspace_id: string
  score: number
  score_tier: string
  status: string
  yupcha_value_prop: string
  company_need: string
  notes: string
  created_at: string
  updated_at: string
  last_enriched_at: string
}

export interface Stats {
  total: number
  by_status: Record<string, number>
  by_tier: Record<string, number>
  by_city: Record<string, number>
  by_source: Record<string, number>
  enrichment: {
    total: number
    with_email: number
    with_phone: number
    with_website: number
    with_linkedin: number
    with_contact: number
    avg_score: number
  }
}

export interface Filters {
  cities: string[]
  sources: string[]
  statuses: string[]
  tiers: string[]
}

export interface Audience {
  id: string
  name: string
  description: string
  filters: Record<string, unknown>
  member_count: number
  created_at: string
  updated_at: string
  refreshed_at: string | null
  refresh_enabled: boolean
  refresh_interval_minutes: number
  next_refresh_at: string | null
  refresh_health: "unverified" | "healthy" | "degraded"
  last_refresh_error: string | null
  consecutive_refresh_failures: number
}

export async function fetchAudiences(signal?: AbortSignal): Promise<Audience[]> {
  const res = await fetch(`${API_BASE}/api/audiences`, {signal})
  if (!res.ok) throw new Error(`Could not load audiences (${res.status})`)
  return res.json()
}

export async function createAudience(data: { name: string; filters: Record<string, unknown> }): Promise<Audience> {
  const res = await fetch(`${API_BASE}/api/audiences`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail || `Could not create audience (${res.status})`)
  }
  return res.json()
}

export async function deleteAudience(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/audiences/${id}`, { method: "DELETE" })
  if (!res.ok) throw new Error(`Could not delete audience (${res.status})`)
}

export async function updateAudience(id: string, data: Partial<Pick<Audience, "name" | "description" | "filters" | "refresh_enabled" | "refresh_interval_minutes">>): Promise<Audience> {
  const res = await fetch(`${API_BASE}/api/audiences/${id}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error(`Could not update audience (${res.status})`)
  return res.json()
}

export interface AudienceMember {
  id: number
  lead_id: number | null
  company_id?: string | null
  person_id?: string | null
  snapshot: Partial<Lead> & Record<string, unknown>
  joined_at: string
  last_seen_at: string
}

export interface AudienceMembershipEvent {
  id: number
  audience_id: string
  lead_id: number | null
  company_id?: string | null
  person_id?: string | null
  event_type: "entered" | "exited"
  snapshot: Partial<Lead> & Record<string, unknown>
  created_at: string
}

export async function fetchAudienceMembers(id: string, offset=0, signal?:AbortSignal): Promise<AudienceMember[]> {
  const res = await fetch(`${API_BASE}/api/audiences/${id}/members?limit=100&offset=${offset}`,{signal})
  if (!res.ok) throw new Error(`Could not load audience members (${res.status})`)
  return res.json()
}

export async function fetchAudienceEvents(id: string, signal?:AbortSignal): Promise<AudienceMembershipEvent[]> {
  const res = await fetch(`${API_BASE}/api/audiences/${id}/events?limit=100`,{signal})
  if (!res.ok) throw new Error(`Could not load audience activity (${res.status})`)
  return res.json()
}

export async function refreshAudience(id: string): Promise<{ audience: Audience; entered: number; exited: number; changed: number; unchanged: number }> {
  const res = await fetch(`${API_BASE}/api/audiences/${id}/refresh`, { method: "POST" })
  if (!res.ok) throw new Error(`Could not refresh audience (${res.status})`)
  return res.json()
}

export interface AudienceDestination {
  id: string
  audience_id: string
  name: string
  destination_type: "webhook" | "hubspot" | "salesforce" | "attio" | "warehouse_http" | "meta_ads" | "google_ads" | "linkedin_ads" | "instantly" | "smartlead" | "heyreach" | "lemlist" | "google_sheets" | "airtable" | "slack"
  enabled: boolean
  config: Record<string, unknown>
  field_map: Record<string, string>
  health_status: "unverified" | "healthy" | "degraded"
  last_error: string | null
  last_success_at: string | null
  latest_run?: DestinationRun | null
  created_at: string
  updated_at: string
}

export interface DestinationRun {
  id: string
  destination_id: string
  status: string
  attempted: number
  succeeded: number
  failed: number
  skipped: number
  error: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
}

export interface DestinationType {
  id: AudienceDestination["destination_type"]
  category: "activation" | "crm" | "warehouse" | "ads" | "sequencer"
  capabilities: string[]
  required_checks: string[]
  maturity: "beta" | "supported"
  certification: {
    mode: "controlled_live"
    validated_at: string
    expires_at: string
    build_sha: string
    validation_run_id: string
    evidence_url: string
    evidence_sha256: string
  } | null
}

export async function fetchDestinationTypes(signal?: AbortSignal): Promise<DestinationType[]> {
  const res = await fetch(`${API_BASE}/api/audience-destinations/types`, { signal, cache: "no-store" })
  if (!res.ok) throw new Error(`Could not load destination types (${res.status})`)
  return validateDestinationCatalog(await res.json())
}

export async function fetchAudienceDestinations(audienceId: string, signal?:AbortSignal): Promise<AudienceDestination[]> {
  const res = await fetch(`${API_BASE}/api/audience-destinations?audience_id=${encodeURIComponent(audienceId)}`,{signal})
  if (!res.ok) throw new Error(`Could not load destinations (${res.status})`)
  return validateDestinationList(await res.json(),audienceId)
}

export async function createAudienceDestination(data: {
  audience_id: string; name: string; destination_type: AudienceDestination["destination_type"]
  config?: Record<string, unknown>; field_map?: Record<string, string>
}): Promise<AudienceDestination> {
  const res = await fetch(`${API_BASE}/api/audience-destinations`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail || `Could not create destination (${res.status})`)
  }
  return res.json()
}

export async function syncAudienceDestination(id: string): Promise<DestinationRun> {
  const res = await fetch(`${API_BASE}/api/audience-destinations/${id}/sync`, { method: "POST" })
  if (!res.ok) throw new Error(`Could not start destination sync (${res.status})`)
  return res.json()
}

export async function retryAudienceDestinationRun(runId: string): Promise<DestinationRun> {
  const res = await fetch(`${API_BASE}/api/audience-destinations/runs/${runId}/retry`, { method: "POST" })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail || `Could not retry destination sync (${res.status})`)
  }
  return res.json()
}

export async function cancelAudienceDestinationRun(runId: string): Promise<DestinationRun> {
  const res = await fetch(`${API_BASE}/api/audience-destinations/runs/${runId}/cancel`, { method: "POST" })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail || `Could not cancel destination sync (${res.status})`)
  }
  return res.json()
}

export interface ResearchPlaybook {
  id: string; name: string; description: string; prompt_template: string
  steps: { key: string; name: string; prompt_template: string; output_format: "text" | "json" }[]
  output_format: "text" | "json"; max_steps: number; cell_budget_usd: number
  version: number; enabled: boolean; schedule_audience_id: string | null
  schedule_interval_minutes: number | null; next_run_at: string | null; created_at: string; updated_at: string
}

export interface PlaybookRun {
  id: string; playbook_id: string; audience_id: string; status: string; prompt_version: number
  max_members: number; attempted: number; succeeded: number; failed: number
  error: string | null; started_at: string | null; finished_at: string | null; created_at: string
}

export interface PlaybookResult {
  id: number; run_id: string; lead_id: number; status: string; value: string
  metadata: Record<string, unknown>; error: string | null; attempts: number; created_at: string; updated_at: string
}

async function playbookJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api/research-playbooks${path}`, init)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail || `Playbook request failed (${res.status})`)
  }
  return res.json()
}

export const fetchResearchPlaybooks = () => playbookJson<ResearchPlaybook[]>("")
export const createResearchPlaybook = (body: { name: string; description?: string; prompt_template: string; steps?: ResearchPlaybook["steps"]; output_format?: "text" | "json"; max_steps?: number; cell_budget_usd?: number }) => playbookJson<ResearchPlaybook>("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
export const patchResearchPlaybook = (id: string, body: Partial<Pick<ResearchPlaybook, "name" | "description" | "prompt_template" | "output_format" | "max_steps" | "cell_budget_usd" | "enabled" | "schedule_audience_id" | "schedule_interval_minutes">>) => playbookJson<ResearchPlaybook>(`/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
export interface PlaybookRunPage {
  runs: PlaybookRun[]; limit: number; offset: number | null
  has_more: boolean; next_cursor: string | null
}
export interface PlaybookResultPage {
  results: PlaybookResult[]; limit: number; offset: number | null
  has_more: boolean; next_cursor: string | null
}

export const fetchPlaybookRuns = (id: string, cursor?: string) => {
  const query = new URLSearchParams({ limit: "50" })
  if (cursor) query.set("cursor", cursor)
  return playbookJson<PlaybookRunPage>(`/${id}/runs?${query}`)
}
export const startPlaybookRun = (id: string, body: { audience_id: string; max_members: number }) => playbookJson<PlaybookRun>(`/${id}/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
export const fetchPlaybookResults = (runId: string, cursor?: string) => {
  const query = new URLSearchParams({ limit: "100" })
  if (cursor) query.set("cursor", cursor)
  return playbookJson<PlaybookResultPage>(`/runs/${runId}/results?${query}`)
}
export const retryPlaybookRun = (runId: string) => playbookJson<PlaybookRun>(`/runs/${runId}/retry`, { method: "POST" })
export const cancelPlaybookRun = (runId: string) => playbookJson<PlaybookRun>(`/runs/${runId}/cancel`, { method: "POST" })

export interface Workspace {
  id: string
  name: string
  description: string
  lead_count: number
  job_count: number
  active_lead_count: number
  created_at: string
  updated_at: string
}

export interface Job {
  id: string
  query: string
  intent: CollectionIntent
  status: string
  tier: number
  attempts: number
  max_attempts: number
  leads_found: number
  workspace_id: string
  proxy_used: string
  error: string
  created_at: string
  started_at: string
  completed_at: string
}

export interface SystemStats {
  proxy_pool: {
    total: number
    http: number
    socks5: number
    socks4: number
    blocked: number
    domain_assignments: number
  }
  rate_limiter: {
    tracked_domains: number
    tripped_domains: string[]
  }
  jobs: {
    total: number
    pending: number
    running: number
    done: number
    failed: number
  }
}

// ── Lead CRUD ───────────────────────────────────────────────────

export async function fetchLeads(params: Record<string, string>): Promise<Lead[]> {
  const qs = new URLSearchParams(params).toString()
  const res = await fetch(`${API_BASE}/api/leads?${qs}`)
  if (!res.ok) throw new Error(`Could not load leads (HTTP ${res.status})`)
  return res.json()
}

export async function fetchStats(): Promise<Stats> {
  const res = await fetch(`${API_BASE}/api/stats`)
  return res.json()
}

export async function fetchFilters(): Promise<Filters> {
  const res = await fetch(`${API_BASE}/api/filters`)
  return res.json()
}

export async function fetchLead(id: number): Promise<Lead> {
  const res = await fetch(`${API_BASE}/api/lead/${id}`)
  if (!res.ok) throw new Error(`Lead ${id} not found (${res.status})`)
  return res.json()
}

export interface ProfileTimelineItem {
  id: string
  kind: "signal" | "audience" | "activation" | "outreach" | "lead"
  title: string
  description: string
  status: string
  occurred_at: number
  metadata: Record<string, unknown>
}

export async function fetchLeadTimeline(id: number): Promise<{ items: ProfileTimelineItem[]; next_before: number | null; next_before_id: string | null }> {
  const res = await fetch(`${API_BASE}/api/lead/${id}/timeline`)
  if (!res.ok) throw new Error(`Could not load profile timeline (${res.status})`)
  return res.json()
}

export interface SimilarLeads {
  reference: string
  count: number
  similar_leads: Lead[]
}

export async function fetchSimilarLeads(id: number, limit = 10): Promise<SimilarLeads> {
  const res = await fetch(`${API_BASE}/api/lead/${id}/similar?limit=${limit}`)
  if (!res.ok) throw new Error(`Similar lookup failed (${res.status})`)
  return res.json()
}

export interface DedupSuggestion {
  master_id: number
  master_company: string
  duplicate_ids: number[]
  duplicate_companies: string[]
  confidence: number
}
export interface DedupResult {
  stats: { total_leads: number; duplicates_found: number; clusters: number }
  merge_suggestions: DedupSuggestion[]
  scanned?: number
}

/** Run dedup over a bounded, filtered subset (city/source/tier/search). */
export async function runDedup(params: Record<string, string>): Promise<DedupResult> {
  const qs = new URLSearchParams(params).toString()
  const res = await fetch(`${API_BASE}/api/leads/dedup?${qs}`, { method: "POST" })
  if (!res.ok) throw new Error(`Dedup failed (${res.status})`)
  return res.json()
}

export async function bulkEnrich(
  lead_ids: number[],
  action: "find_emails" | "scrape_website",
): Promise<{ ok: boolean; job_id: string; count: number; action: string }> {
  const res = await fetch(`${API_BASE}/api/leads/bulk-enrich`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lead_ids, action }),
  })
  if (!res.ok) throw new Error(`Bulk enrich failed (${res.status})`)
  return res.json()
}

export async function mergeDuplicates(master_id: number, duplicate_ids: number[]): Promise<void> {
  const res = await fetch(`${API_BASE}/api/leads/dedup/merge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ master_id, duplicate_ids }),
  })
  if (!res.ok) throw new Error(`Merge failed (${res.status})`)
}

export async function updateStatus(id: number, status: string, note = ""): Promise<void> {
  await fetch(`${API_BASE}/api/lead/${id}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status, note }),
  })
}

export async function updateLead(id: number, fields: Partial<Lead>): Promise<void> {
  await fetch(`${API_BASE}/api/lead/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  })
}

export async function deleteLead(id: number): Promise<void> {
  await fetch(`${API_BASE}/api/lead/${id}`, { method: "DELETE" })
}

export async function addLead(data: Partial<Lead>): Promise<{ ok: boolean; id: number }> {
  const res = await fetch(`${API_BASE}/api/lead`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })
  if (!res.ok) {
    const body: { detail?: string | { message?: string } } = await res.json().catch(() => ({}))
    const detail = body.detail
    throw new Error(typeof detail === "string" ? detail : detail?.message || `Could not add lead (${res.status})`)
  }
  return res.json()
}

export type EnrichAction = "web_research" | "find_emails" | "scrape_website" | "find_phone" | "find_address"

export async function enrichLead(
  id: number,
  action: EnrichAction,
  onEvent: (event: Record<string, unknown>) => void,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/lead/${id}/enrich?action=${action}`, {
    method: "POST",
  })
  if (!res.ok || !res.body) throw new Error(`Enrich failed: ${res.status}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() || ""
    for (const line of lines) {
      if (line.startsWith("data: ")) {
        try {
          const data = JSON.parse(line.slice(6))
          onEvent(data)
        } catch { /* skip */ }
      }
    }
  }
}

export async function downloadLeadsCSV(params: Record<string, string> = {}) {
  const qs = new URLSearchParams(params).toString()
  const res = await fetch(`${API_BASE}/api/export/csv?${qs}`)
  if (!res.ok) throw new Error(`Export failed (HTTP ${res.status}).`)
  downloadData(await res.blob(), "leads.csv", "text/csv")
}

// ── Collection & Jobs ───────────────────────────────────────────

export type CollectionIntent =
  | "market_search"
  | "company_research"
  | "people_at_company"
  | "technology_users"
  | "signal_monitor"

export interface CollectionIntentOption {
  key: string
  intent: CollectionIntent
  label: string
  description: string
  route: string
  draft: string
}

export interface CollectionQueued {
  ok: true
  job_id: string
  query: string
  intent: "market_search"
}

export interface CollectionClarification {
  ok: false
  query: string
  intent: CollectionIntent
  domain: string
  entity: string
  clarification_kind: string
  clarification_required: true
  reason: string
  message: string
  options: CollectionIntentOption[]
}

export type CollectionResponse = CollectionQueued | CollectionClarification
export const COLLECTION_CLARIFICATION_EVENT = "opengtm:collection-clarification"
export const CHAT_DRAFT_EVENT = "opengtm:chat-draft"

export async function submitCollect(
  query: string,
  workspace_id?: string,
  intent?: CollectionIntent,
): Promise<CollectionResponse> {
  const res = await fetch(`${API_BASE}/api/collect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, workspace_id: workspace_id || "", intent }),
  })
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}))
    throw new Error(payload.detail || `Collection request failed (${res.status})`)
  }
  return res.json()
}

export async function fetchJobs(status?: string): Promise<Job[]> {
  const qs = status ? `?status=${status}` : ""
  const res = await fetch(`${API_BASE}/api/jobs${qs}`)
  const payload: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const detail =
      payload && typeof payload === "object" && "detail" in payload
        ? (payload as { detail?: unknown }).detail
        : null
    const suffix = typeof detail === "string" && detail ? `: ${detail}` : ""
    throw new Error(`Jobs request failed (${res.status})${suffix}`)
  }
  if (!Array.isArray(payload)) {
    throw new Error("Jobs response must be an array")
  }
  return payload as Job[]
}

export async function fetchSystemStats(): Promise<SystemStats> {
  const res = await fetch(`${API_BASE}/api/system-stats`)
  return res.json()
}

// ── Workspaces ──────────────────────────────────────────────────

export async function fetchWorkspaces(): Promise<Workspace[]> {
  const res = await fetch(`${API_BASE}/api/workspaces`)
  return res.json()
}

export async function createWorkspace(name: string, description?: string): Promise<{ ok: boolean; id: string }> {
  const res = await fetch(`${API_BASE}/api/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, description: description || "" }),
  })
  return res.json()
}

export async function deleteWorkspace(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/workspaces/${id}`, { method: "DELETE" })
}

// ── Chat / Conversations ────────────────────────────────────────

export interface Conversation {
  id: string
  title: string
  created_at: string
  updated_at: string
}

export interface ChatMessage {
  id: string
  conversation_id: string
  role: "user" | "assistant" | "system" | "tool"
  content: string
  tool_data: string | null
  created_at: string
}

export async function fetchConversations(): Promise<Conversation[]> {
  const res = await fetch(`${API_BASE}/api/copilotkit/conversations`)
  const data = await res.json()
  return data.conversations || []
}

export async function fetchConversationMessages(id: string): Promise<{ conversation: Conversation; messages: ChatMessage[] }> {
  const res = await fetch(`${API_BASE}/api/copilotkit/conversations/${id}`)
  return res.json()
}

export async function deleteConversation(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/copilotkit/conversations/${id}`, { method: "DELETE" })
}

// Verbatim OpenAI-style tool call echoed by the server in a confirmation event.
export interface ToolCall {
  id: string
  type: string
  function: { name: string; arguments: string }
}

export interface ApprovedToolCall {
  tool_call: ToolCall
  decision: "approve" | "deny"
}

export interface ChatStreamEvent {
  conversation_id?: string
  content?: string
  tool_call?: { name: string; args: Record<string, unknown> }
  tool_result?: { name: string; result: Record<string, unknown> }
  tool_denied?: { name: string }
  intent_clarification?: CollectionClarification
  confirmation_required?: {
    confirmation_id: string
    tool_call: ToolCall
    name: string
    args: Record<string, unknown>
    description: string
    level: "high" | "medium" | "low"
    label: string
  }
  awaiting_confirmation?: boolean
  warning?: string
  error?: string
}

export interface StreamChatOpts {
  signal?: AbortSignal
  approvedToolCalls?: ApprovedToolCall[]
  companyResearch?: boolean
}

export async function streamChat(
  messages: Array<{ role: string; content: string }>,
  conversationId: string | null,
  onEvent: (event: ChatStreamEvent) => void,
  opts: StreamChatOpts = {},
): Promise<void> {
  // Cloud chat (CHAT_REQUIRE_AUTH) fails closed: send Authorization + the active
  // workspace explicitly so enabling cloud auth does not 401 the real client.
  // (The global fetch interceptor in auth.ts also attaches these to /api/*; we
  // set them here too so the chat client's tenancy is explicit and robust.)
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  const token = getToken()
  if (token) headers["Authorization"] = `Bearer ${token}`
  const ws = getActiveWorkspace()
  if (ws) headers["X-Workspace-Id"] = ws

  const res = await fetch(`${API_BASE}/api/copilotkit`, {
    method: "POST",
    headers,
    signal: opts.signal,
    body: JSON.stringify({
      messages,
      conversation_id: conversationId,
      ...(opts.companyResearch ? { company_research: true } : {}),
      ...(opts.approvedToolCalls?.length ? { approved_tool_calls: opts.approvedToolCalls } : {}),
    }),
  })
  if (!res.ok || !res.body) throw new Error(`Chat failed: ${res.status}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() || ""
    for (const line of lines) {
      if (line.startsWith("data: ")) {
        const raw = line.slice(6)
        if (raw === "[DONE]") return
        try {
          onEvent(JSON.parse(raw))
        } catch { /* skip */ }
      }
    }
  }
}

// ── Analytics ────────────────────────────────────────────────────

export interface AnalyticsOverview {
  total_leads: number
  leads_this_week: number
  leads_this_month: number
  avg_score: number
  tiers: Record<string, number>
  enrichment: {
    total: number
    with_email: number
    with_phone: number
    with_website: number
    with_contact: number
    with_linkedin: number
    email_pct: number
    phone_pct: number
    website_pct: number
    contact_pct: number
  }
  email_confidence: Record<string, number>
  jobs: {
    total: number
    completed: number
    failed: number
    success_rate: number
  }
  // Shared records and workbook activity. Absent when talking to a backend older than this field set.
  records?: AnalyticsRecords
  activity?: AnalyticsActivity
  providers?: AnalyticsProvider[]
  spend?: AnalyticsSpend
  legacy?: { present: boolean; leads: number }
}

export interface AnalyticsRecords {
  companies: number
  people: number
  people_with_email: number
  verified_emails: number
  companies_needing_domain: number
  email_pct: number
  verified_pct: number
}
export interface AnalyticsActivity {
  window_days: number
  workbooks: number
  workbooks_run: number
  running_workbooks: number
  failed_workbooks: number
  cells_filled: number
  cells_no_data: number
  fill_rate_pct: number
  by_day: { date: string; filled: number; no_data: number }[]
}
export interface AnalyticsProvider {
  provider: string
  cells_filled: number
  share_pct: number
  paid_attempts: number
  spend_usd: number
}
export interface AnalyticsSpend {
  window_days: number
  window_usd: number
  total_usd: number
  by_day: { date: string; usd: number }[]
}

export interface AnalyticsPipeline {
  statuses: Record<string, number>
  status_tiers: Record<string, Record<string, number>>
}

export interface AnalyticsCollection {
  jobs_by_day: Array<{ day: string; jobs: number; leads: number; completed: number }>
  leads_by_day: Array<{ day: string; count: number }>
  avg_leads_per_job: number
}

export interface AnalyticsEnrichment {
  source_quality: Array<{ source: string; count: number; avg_score: number; with_email: number; with_phone: number; with_contact: number }>
  by_city: Array<{ city: string; count: number; avg_score: number }>
  score_distribution: Array<{ range: string; count: number }>
}

export interface AnalyticsLLM {
  by_day: Array<{ day: string; tokens: number; calls: number; providers: string }>
  by_provider: Array<{ provider: string; tokens: number; calls: number }>
  total_tokens: number
  total_calls: number
}

export async function fetchAnalyticsOverview(signal?: AbortSignal): Promise<AnalyticsOverview> {
 const value=await jsonOrThrow<AnalyticsOverview>(await fetch(`${API_BASE}/api/analytics/overview`,{signal}))
 validateAnalytics("overview",value)
 return value
}

export async function fetchAnalyticsPipeline(signal?: AbortSignal): Promise<AnalyticsPipeline> {
 const value=await jsonOrThrow<AnalyticsPipeline>(await fetch(`${API_BASE}/api/analytics/pipeline`,{signal}))
 validateAnalytics("pipeline",value)
 return value
}

export async function fetchAnalyticsCollection(signal?: AbortSignal): Promise<AnalyticsCollection> {
 const value=await jsonOrThrow<AnalyticsCollection>(await fetch(`${API_BASE}/api/analytics/collection`,{signal}))
 validateAnalytics("collection",value)
 return value
}

export async function fetchAnalyticsEnrichment(signal?: AbortSignal): Promise<AnalyticsEnrichment> {
 const value=await jsonOrThrow<AnalyticsEnrichment>(await fetch(`${API_BASE}/api/analytics/enrichment`,{signal}))
 validateAnalytics("enrichment",value)
 return value
}

export async function fetchAnalyticsLLM(signal?: AbortSignal): Promise<AnalyticsLLM> {
 const value=await jsonOrThrow<AnalyticsLLM>(await fetch(`${API_BASE}/api/analytics/llm`,{signal}))
 validateAnalytics("llm",value)
 return value
}

// ════════════════════════════════════════════════════════════════════════════
// GTM Automation UI — Outreach · Automations · Watches + meta (role/flags)
//
// All fetch fns below route errors through `ApiError`/`jsonOrThrow` so 4xx/5xx
// `detail` strings surface to the UI instead of being swallowed. No auth or
// workspace headers are set here — the fetch interceptor in `auth.ts` attaches
// Authorization + X-Workspace-Id to every `/api/*` request.
// ════════════════════════════════════════════════════════════════════════════

/** Typed error carrying the backend `detail` + HTTP status for reactive gating. */
export class ApiError extends Error {
  status: number
  detail: string
  body?: unknown
  constructor(status: number, detail: string, body?: unknown) {
    super(detail)
    this.name = "ApiError"
    this.status = status
    this.detail = detail
    this.body = body
  }
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail =
      (data as { detail?: unknown })?.detail
    throw new ApiError(
      res.status,
      typeof detail === "string" ? detail : `HTTP ${res.status}`,
      data,
    )
  }
  return data as T
}

const JSON_HEADERS = { "Content-Type": "application/json" }

/** GET helper. */
function apiGet<T>(path: string): Promise<T> {
  return fetch(`${API_BASE}${path}`).then(jsonOrThrow<T>)
}

/** Mutation helper (POST/PUT/PATCH/DELETE) with JSON body + error surfacing. */
function apiSend<T>(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  return fetch(`${API_BASE}${path}`, {
    method,
    headers: JSON_HEADERS,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }).then(jsonOrThrow<T>)
}

// ── Meta: per-workspace role + feature flags ────────────────────────────────

export type WorkspaceRole = "owner" | "admin" | "editor" | "member"

export interface MeContext {
  user_id: string
  workspace_id: string
  role: WorkspaceRole
  is_owner: boolean
}

export interface FeatureFlags {
  automations_enabled: boolean
  intent_poller_enabled: boolean
  pg_lead_store: boolean
  allow_legacy_outreach: boolean
}

export const fetchMeContext = (): Promise<MeContext> =>
  apiGet<MeContext>("/api/me/context")

export const fetchFlags = (): Promise<FeatureFlags> =>
  apiGet<FeatureFlags>("/api/flags")

// ════════════════════════════ Outreach types ═══════════════════════════════

export interface DraftEvidenceSource {
  source_url: string
  label: string
  observed_at: string
  confidence: number
}

export interface DraftSentenceEvidence {
  sentence_id: string
  text: string
  personalized: boolean
  claim_ids: string[]
  evidence: DraftEvidenceSource[]
}

export interface GroundedOutreachDraft {
  id: string
  person_id: string
  person_name: string
  company: string
  title: string
  to_email: string
  contact_status: "verified" | "risky"
  risky_approved: boolean
  generic_inbox: boolean
  is_role_address: boolean
  subject: string
  body_text: string
  state: "draft" | string
  sent_at: string | null
  send_performed: boolean
  created_at: string | null
  updated_at: string | null
  sentence_evidence?: DraftSentenceEvidence[]
  source_snapshot?: Record<string, unknown>
}

export interface SeqStep {
  step_number: number
  subject: string
  body_html: string
  delay_hours: number
}

export interface Sequence {
  id: string
  workspace_id: string
  name: string
  description: string
  steps: SeqStep[]
  status: string
  daily_limit: number
  send_window_start: number
  send_window_end: number
  send_window_tz: string
  consent_basis: string
  bounce_count: number
  complaint_count: number
  auto_paused: boolean
  created_at: string
  updated_at: string
}

// Known per-status keys are explicit (the loose index sig only covers extras),
// so a typo'd known stat key fails typecheck.
export interface SeqStats {
  total: number
  emails_sent: number
  bounce_count: number
  complaint_count: number
  auto_paused: boolean
  pending?: number
  scheduled?: number
  sent?: number
  opened?: number
  replied?: number
  bounced?: number
  failed?: number
  skipped?: number
  suppressed?: number
  completed?: number
  [status: string]: number | boolean | undefined
}

export interface SeqSend {
  id: string
  sequence_id: string
  enrollment_id: string
  lead_id: number
  step_number: number
  to_email: string
  subject: string
  status: string
  skip_reason: string | null
  message_id: string | null
  charged_usd: number
  migrated: boolean
  error: string | null
  sent_at: string | null
  created_at: string
}

export interface Suppression {
  id: string
  email: string
  reason: string
  source: string
  locked: boolean
  created_at: string
}

export interface SmtpStatus {
  footer?: string
  port?: number
  configured: boolean
  host: string | null
  email: string | null
  from_name: string
  max_per_hour: number
}

export interface CreateSequenceRequest {
  name: string
  description?: string
  steps: SeqStep[]
  daily_limit?: number
  send_window_start?: number
  send_window_end?: number
  send_window_tz?: string
  consent_basis: string
}

export interface EnrollLeadsRequest {
  lead_ids: number[]
  consent_source: string
}

export interface EnrollResult {
  enrolled: number
  skipped: { lead_id: number; reason: string }[]
  total_lead_ids: number
}

// ═══════════════════════════ Automations types ═════════════════════════════

export type TriggerType =
  | "on_signal"
  | "on_row_changed"
  | "on_row_added"
  | "on_schedule"
  | "on_audience_enter"
  | "on_audience_exit"

export type ActionType =
  | "re_enrich"
  | "push_crm"
  | "webhook"
  | "sequencer"
  | "send_email"

export interface RuleAction {
  type: ActionType
  config: Record<string, unknown>
}

export interface Trigger {
  id: string
  workspace_id: string
  name: string
  enabled: boolean
  trigger_type: TriggerType
  trigger_config: Record<string, unknown>
  condition: string
  actions: RuleAction[]
  scope_workbook_ids: string[]
  stop_on_error: boolean
  max_spend_usd_per_day: number | null
  max_actions_per_day: number | null
  next_run_at: string | null
  schedule_anchor: string | null
  last_fired_at: string | null
  created_by: string
  created_at: string
  updated_at: string
}

export interface TriggerRun {
  id: string
  trigger_id: string
  trigger_name_snapshot: string
  job_id: string | null
  status: string
  fire_source: string
  fire_key: string
  matched_rows: number
  actions_attempted: number
  actions_succeeded: number
  actions_skipped: number
  actions_failed: number
  total_charged_usd: number
  error: string | null
  started_at: string | null
  finished_at: string | null
}

export interface ActionResult {
  id: string
  run_id: string
  trigger_id: string
  workbook_id: string
  row_id: string
  lead_id: number | null
  action_index: number
  action_type: ActionType
  status: string
  skip_reason: string | null
  charged_usd: number
  result_summary: string
  error: string | null
  created_at: string
}

export interface PreviewResult {
  matched: number
  projected_total_usd: number
  sample: {
    row_id: string
    workbook_id: string
    condition_pass: boolean
    actions: {
      type: ActionType
      would_charge_usd: number
      resolved_payload_preview: unknown
    }[]
  }[]
}

/** `POST /run` is async and returns NO run_id — resolve the run via fire_key. */
export interface RunHandle {
  job_id: string
  fire_key: string
  dry_run: boolean
}

export interface CreateTriggerRequest {
  name: string
  trigger_type: TriggerType
  trigger_config?: Record<string, unknown>
  condition?: string
  actions: RuleAction[]
  scope_workbook_ids?: string[]
  stop_on_error?: boolean
  max_spend_usd_per_day?: number | null
  max_actions_per_day?: number | null
}

// ═══════════════════════════════ Watches types ═════════════════════════════

export type WatchKind = "funding" | "hiring" | "feed" | "company" | "account_group"
export type CreatableWatchKind = Exclude<WatchKind, "account_group">
export type WatchInterval = "hourly" | "daily" | "weekly"

export interface Watch {
  id: string
  workspace_id: string
  kind: WatchKind
  target: string
  resolved_cik: string | null
  lead_id: number | null
  signal_types: string[]
  interval: WatchInterval
  enabled: boolean
  next_poll_at: string | null
  last_polled_at: string | null
  last_error: string | null
  consecutive_failures: number
  cursor: Record<string, unknown>
  created_at: string
  workbook_id?: string | null
  scope_key?: string | null
  account_count?: number
  account_ids?: string[]
  state?: "active" | "degraded" | "paused"
  attempt_count?: number
  last_error_class?: string | null
  next_retry_at?: string | null
  collector_health?: Record<string, unknown>
  manual_retry_action?: { method: string; url: string; label: string }
}

// `/signals` returns the FULL signal dict; created_at is a NUMBER (epoch),
// read is 0|1 — matching signals.tsx.
export interface WatchSignal {
  id: string
  workspace_id: string
  lead_id: number | null
  company: string
  signal_type: string
  title: string
  description: string
  source: string
  source_url: string | null
  weight: number
  created_at: number
  read: number
}

export interface WatchCreate {
  kind: CreatableWatchKind
  target: string
  lead_id?: number
  signal_types?: string[]
  interval?: WatchInterval
  create_webhook_rule?: boolean
  webhook_url?: string
  webhook_secret_ref?: string
}

export interface PollResult {
  status: "queued" | "already_queued"
  fire_key: string
  job_id?: string
}

// ═══════════════════════════ Outreach fetch fns ════════════════════════════

const OUT = "/api/outreach"

export const listGroundedDrafts = (): Promise<{ drafts: GroundedOutreachDraft[] }> =>
  apiGet(`${OUT}/drafts`)

export const getGroundedDraft = (id: string): Promise<GroundedOutreachDraft> =>
  apiGet(`${OUT}/drafts/${encodeURIComponent(id)}`)

export const listSequences = (): Promise<{ sequences: Sequence[] }> =>
  apiGet(`${OUT}/sequences`)

export const createSequence = (
  b: CreateSequenceRequest,
): Promise<{ id: string; name: string; status: string }> =>
  apiSend(`${OUT}/sequences`, "POST", b)

export const getSequence = (
  id: string,
): Promise<Sequence & { stats: SeqStats }> =>
  apiGet(`${OUT}/sequences/${id}`)

export const updateSequence = (
  id: string,
  b: Partial<CreateSequenceRequest> & { status?: string },
): Promise<{ status: string; id: string }> =>
  apiSend(`${OUT}/sequences/${id}`, "PUT", b)

export const deleteSequence = (id: string): Promise<{ status: string }> =>
  apiSend(`${OUT}/sequences/${id}`, "DELETE")

export const saveSequenceDraft = (id: string, updatedAt: string | null, steps: SeqStep[]): Promise<{ id: string }> =>
  apiSend(`${OUT}/sequences/${encodeURIComponent(id)}/draft`, "PUT", { updated_at: updatedAt, steps })

export const startSequence = (id: string): Promise<{ status: string }> =>
  apiSend(`${OUT}/sequences/${id}/start`, "POST")

export const pauseSequence = (id: string): Promise<{ status: string }> =>
  apiSend(`${OUT}/sequences/${id}/pause`, "POST")

export const enrollLeads = (
  id: string,
  b: EnrollLeadsRequest,
): Promise<EnrollResult> =>
  apiSend(`${OUT}/sequences/${id}/enroll`, "POST", b)

export const executeSequence = (
  id: string,
): Promise<{ enqueued: number }> =>
  apiSend(`${OUT}/sequences/${id}/execute`, "POST")

export const getSequenceStats = (id: string): Promise<SeqStats> =>
  apiGet(`${OUT}/sequences/${id}/stats`)

export const listSends = (id: string): Promise<{ sends: SeqSend[] }> =>
  apiGet(`${OUT}/sequences/${id}/sends`)

export const getSmtpStatus = (): Promise<SmtpStatus> =>
  apiGet(`${OUT}/smtp/status?include_sender=true`)

export const updateSmtp = (
  b: Record<string, unknown>,
): Promise<{ status: string }> =>
  apiSend(`${OUT}/smtp/config`, "PUT", b)

export const testSmtp = (
  to_email: string,
): Promise<{ status: string; message: string }> =>
  apiSend(`${OUT}/smtp/test`, "POST", { to_email })

export const listSuppressions = (): Promise<{ suppressions: Suppression[] }> =>
  apiGet(`${OUT}/suppressions`)

export const addSuppression = (
  email: string,
): Promise<{ status: string; added: boolean }> =>
  apiSend(`${OUT}/suppressions`, "POST", { email })

export const removeSuppression = (
  email: string,
): Promise<{ status: string }> =>
  apiSend(`${OUT}/suppressions/${encodeURIComponent(email)}`, "DELETE")

// ══════════════════════════ Automations fetch fns ══════════════════════════

const AUTO = "/api/automations"

export const listTriggers = (p?: {
  enabled?: boolean
  trigger_type?: TriggerType
}): Promise<Trigger[]> => {
  const qs = new URLSearchParams()
  if (p?.enabled !== undefined) qs.set("enabled", String(p.enabled))
  if (p?.trigger_type) qs.set("trigger_type", p.trigger_type)
  const suffix = qs.toString() ? `?${qs}` : ""
  return apiGet(`${AUTO}/triggers${suffix}`)
}

export const createTrigger = (b: CreateTriggerRequest): Promise<Trigger> =>
  apiSend(`${AUTO}/triggers`, "POST", b)

export const getTrigger = (
  id: string,
): Promise<Trigger & { recent_runs: TriggerRun[] }> =>
  apiGet(`${AUTO}/triggers/${id}`)

export const patchTrigger = (
  id: string,
  b: Partial<CreateTriggerRequest>,
): Promise<Trigger> =>
  apiSend(`${AUTO}/triggers/${id}`, "PATCH", b)

export const deleteTrigger = (id: string): Promise<{ deleted: boolean }> =>
  apiSend(`${AUTO}/triggers/${id}`, "DELETE")

export const pauseTrigger = (id: string): Promise<{ enabled: boolean }> =>
  apiSend(`${AUTO}/triggers/${id}/pause`, "POST")

export const resumeTrigger = (
  id: string,
): Promise<{ enabled: boolean; next_run_at: string | null }> =>
  apiSend(`${AUTO}/triggers/${id}/resume`, "POST")

export const previewTrigger = (
  id: string,
  b: { row_ids?: string[]; limit?: number },
): Promise<PreviewResult> =>
  apiSend(`${AUTO}/triggers/${id}/preview`, "POST", b)

export const runTrigger = (
  id: string,
  b: { row_ids?: string[]; dry_run: boolean },
): Promise<RunHandle> =>
  apiSend(`${AUTO}/triggers/${id}/run`, "POST", b)

export const listRuns = (
  id: string,
  limit?: number,
): Promise<TriggerRun[]> => {
  const suffix = limit ? `?limit=${limit}` : ""
  return apiGet(`${AUTO}/triggers/${id}/runs${suffix}`)
}

export const getRun = (
  runId: string,
): Promise<TriggerRun & { action_results: ActionResult[] }> =>
  apiGet(`${AUTO}/runs/${runId}`)

// ════════════════════════════ Watches fetch fns ════════════════════════════

const WATCH = "/api/watches"

export const listWatches = (p?: {
  limit?: number
  offset?: number
  cursor?: string
}): Promise<{ watches: Watch[]; limit: number; offset: number | null; has_more: boolean; next_cursor: string | null }> => {
  const qs = new URLSearchParams()
  if (p?.limit !== undefined) qs.set("limit", String(p.limit))
  if (p?.offset !== undefined) qs.set("offset", String(p.offset))
  if (p?.cursor) qs.set("cursor", p.cursor)
  const suffix = qs.toString() ? `?${qs}` : ""
  return apiGet(`${WATCH}${suffix}`)
}

export const createWatch = (
  b: WatchCreate,
): Promise<Watch & { webhook_rule_id?: string }> =>
  apiSend(`${WATCH}`, "POST", b)

export const getWatch = (id: string): Promise<Watch> =>
  apiGet(`${WATCH}/${id}`)

export const patchWatch = (
  id: string,
  b: Partial<WatchCreate> & { enabled?: boolean },
): Promise<Watch> =>
  apiSend(`${WATCH}/${id}`, "PATCH", b)

export const deleteWatch = (
  id: string,
): Promise<{ deleted: boolean; id: string }> =>
  apiSend(`${WATCH}/${id}`, "DELETE")

export const pollWatch = (id: string): Promise<PollResult> =>
  apiSend(`${WATCH}/${id}/poll`, "POST")

export const listWatchSignals = (
  id: string,
  p?: { signal_type?: string; limit?: number; offset?: number; cursor?: string },
): Promise<{ signals: WatchSignal[]; limit: number; offset: number | null; has_more: boolean; next_cursor: string | null }> => {
  const qs = new URLSearchParams()
  if (p?.signal_type) qs.set("signal_type", p.signal_type)
  if (p?.limit !== undefined) qs.set("limit", String(p.limit))
  if (p?.offset !== undefined) qs.set("offset", String(p.offset))
  if (p?.cursor) qs.set("cursor", p.cursor)
  const suffix = qs.toString() ? `?${qs}` : ""
  return apiGet(`${WATCH}/${id}/signals${suffix}`)
}

/** signal_types each watch kind may emit (mirrors backend watches.py:41). */
export const WATCH_KIND_SIGNAL_TYPES: Record<WatchKind, string[]> = {
  funding: ["company_funded", "executive_hired"],
  hiring: ["hiring_surge", "new_tech_adopted"],
  feed: ["news"],
  company: [
    "company_funded",
    "executive_hired",
    "hiring_surge",
    "new_tech_adopted",
  ],
  account_group: [
    "partnership_hiring",
    "leadership_change",
    "funding",
    "pricing_page_change",
  ],
}

/** Action types offered in the builder by default (legacy types omitted). */
export const DEFAULT_ACTION_TYPES: ActionType[] = [
  "re_enrich",
  "push_crm",
  "webhook",
]
export const LEGACY_ACTION_TYPES: ActionType[] = ["sequencer", "send_email"]
