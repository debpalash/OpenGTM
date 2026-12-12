import { fetchProviderSettings } from "@/features/settings/provider-client"
import { catalogRefreshDelay } from "@/features/activation/destination-catalog"
import { getActiveWorkspace } from "./auth"
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useCallback, useState } from "react"
import { queryKeys } from "./query-client"
import { openEventStream } from "./events"
import {
  fetchLeads, fetchStats, fetchFilters, fetchJobs,
  fetchSystemStats, fetchWorkspaces, submitCollect,
  updateStatus, updateLead, deleteLead, addLead, fetchLead, fetchLeadTimeline,
  fetchConversations, fetchConversationMessages,
  fetchAnalyticsOverview, fetchAnalyticsPipeline,
  fetchAnalyticsCollection, fetchAnalyticsEnrichment, fetchAnalyticsLLM,
  COLLECTION_CLARIFICATION_EVENT,
  type Lead, type Job, type CollectionIntent,
  fetchAudiences, createAudience, deleteAudience,
  fetchAudienceMembers, fetchAudienceEvents, refreshAudience, updateAudience,
  fetchAudienceDestinations, fetchDestinationTypes, createAudienceDestination, syncAudienceDestination, retryAudienceDestinationRun, cancelAudienceDestinationRun,
  fetchResearchPlaybooks, createResearchPlaybook, patchResearchPlaybook, fetchPlaybookRuns, startPlaybookRun, fetchPlaybookResults, retryPlaybookRun, cancelPlaybookRun,
} from "./api"

// ── Leads ───────────────────────────────────────────────────────

export function useLeads(filters: Record<string, string> = {}, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.leads.list(filters),
    queryFn: () => fetchLeads(filters),
    enabled: options.enabled,
  })
}

export function useLead(id: number) {
  return useQuery({
    queryKey: queryKeys.leads.detail(id),
    queryFn: () => fetchLead(id),
    enabled: !!id,
  })
}

export function useStats() {
  return useQuery({
    queryKey: queryKeys.stats.all,
    queryFn: fetchStats,
    staleTime: 10 * 1000,
  })
}

export function useFilters() {
  return useQuery({
    queryKey: queryKeys.filters,
    queryFn: fetchFilters,
    staleTime: 60 * 1000,
  })
}

export function useLeadTimeline(id: number) {
  return useQuery({
    queryKey: queryKeys.leads.timeline(id),
    queryFn: () => fetchLeadTimeline(id),
    enabled: !!id,
  })
}

export function useAudiences() {
  return useQuery({ queryKey: [...queryKeys.audiences.all,getActiveWorkspace()], queryFn: ({signal})=>fetchAudiences(signal) })
}

export function useAudienceMembers(id: string | null, offset=0) {
  return useQuery({
    queryKey: [...queryKeys.audiences.members(id ?? ""),getActiveWorkspace(),offset],
    queryFn: ({signal}) => fetchAudienceMembers(id!,offset,signal), enabled: !!id,
  })
}

export function useAudienceEvents(id: string | null) {
  return useQuery({
    queryKey: [...queryKeys.audiences.events(id ?? ""),getActiveWorkspace()],
    queryFn: ({signal}) => fetchAudienceEvents(id!,signal), enabled: !!id,
  })
}

export function useCreateAudience() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: createAudience,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audiences.all }),
  })
}

export function useDeleteAudience() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: deleteAudience,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audiences.all }),
  })
}

export function useRefreshAudience() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: refreshAudience,
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: queryKeys.audiences.all })
      qc.invalidateQueries({ queryKey: queryKeys.audiences.members(result.audience.id) })
      qc.invalidateQueries({ queryKey: queryKeys.audiences.events(result.audience.id) })
    },
  })
}

export function useUpdateAudience() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateAudience>[1] }) => updateAudience(id, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audiences.all }),
  })
}

export function useAudienceDestinations(audienceId: string | null) {
  return useQuery({
    queryKey: [...queryKeys.audienceDestinations(audienceId ?? ""),getActiveWorkspace()],
    queryFn: ({signal}) => fetchAudienceDestinations(audienceId!,signal), enabled: !!audienceId,
    refetchInterval: 5_000,
  })
}

export function useDestinationTypes() {
  return useQuery({
    queryKey: ["audience-destination-types", getActiveWorkspace()],
    queryFn: ({ signal }) => fetchDestinationTypes(signal),
    staleTime: 0,
    retry: false,
    networkMode: "always",
    refetchInterval: ({ state }) =>
      state.status === "success" && state.fetchStatus === "idle" && state.data
        ? catalogRefreshDelay(state.data)
        : false,
    refetchIntervalInBackground: true,
  })
}

export function useCreateAudienceDestination() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: createAudienceDestination,
    onSuccess: (destination) => qc.invalidateQueries({ queryKey: queryKeys.audienceDestinations(destination.audience_id) }),
  })
}

export function useSyncAudienceDestination(audienceId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: syncAudienceDestination,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audienceDestinations(audienceId ?? "") }),
  })
}

export function useRetryAudienceDestination(audienceId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: retryAudienceDestinationRun,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audienceDestinations(audienceId ?? "") }),
  })
}

export function useCancelAudienceDestination(audienceId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: cancelAudienceDestinationRun,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.audienceDestinations(audienceId ?? "") }),
  })
}

export function useResearchPlaybooks() {
  return useQuery({ queryKey: queryKeys.playbooks.all, queryFn: fetchResearchPlaybooks })
}

export function useCreateResearchPlaybook() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: createResearchPlaybook, onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.playbooks.all }) })
}

export function usePatchResearchPlaybook() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: ({ id, body }: { id: string; body: Parameters<typeof patchResearchPlaybook>[1] }) => patchResearchPlaybook(id, body), onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.playbooks.all }) })
}

export function usePlaybookRuns(playbookId: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.playbooks.runs(playbookId ?? ""),
    queryFn: ({ pageParam }) => fetchPlaybookRuns(playbookId!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.next_cursor ?? undefined,
    enabled: !!playbookId,
    refetchInterval: 3000,
  })
}

export function useStartPlaybookRun(playbookId: string | null) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: ({ id, audience_id, max_members }: { id: string; audience_id: string; max_members: number }) => startPlaybookRun(id, { audience_id, max_members }), onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.playbooks.runs(playbookId ?? "") }) })
}

export function usePlaybookResults(runId: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.playbooks.results(runId ?? ""),
    queryFn: ({ pageParam }) => fetchPlaybookResults(runId!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.next_cursor ?? undefined,
    enabled: !!runId,
    refetchInterval: 3000,
  })
}

export function useRetryPlaybookRun(playbookId: string | null, runId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => retryPlaybookRun(runId!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.playbooks.runs(playbookId ?? "") })
      qc.invalidateQueries({ queryKey: queryKeys.playbooks.results(runId ?? "") })
    },
  })
}

export function useCancelPlaybookRun(playbookId: string | null, runId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => cancelPlaybookRun(runId!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.playbooks.runs(playbookId ?? "") })
      qc.invalidateQueries({ queryKey: queryKeys.playbooks.results(runId ?? "") })
    },
  })
}

// ── Mutations ───────────────────────────────────────────────────

export function useUpdateStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status, note }: { id: number; status: string; note?: string }) =>
      updateStatus(id, status, note),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.leads.all })
      qc.invalidateQueries({ queryKey: queryKeys.stats.all })
    },
  })
}

export function useUpdateLead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, fields }: { id: number; fields: Partial<Lead> }) =>
      updateLead(id, fields),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.leads.all })
    },
  })
}

export function useDeleteLead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => deleteLead(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.leads.all })
      qc.invalidateQueries({ queryKey: queryKeys.stats.all })
    },
  })
}

export function useAddLead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (data: Partial<Lead>) => addLead(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.leads.all })
      qc.invalidateQueries({ queryKey: queryKeys.stats.all })
    },
  })
}

export function useCollect() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ query, workspace_id, intent }: {
      query: string
      workspace_id?: string
      intent?: CollectionIntent
    }) => submitCollect(query, workspace_id, intent),
    onSuccess: (result) => {
      if (!result.ok && result.clarification_required) {
        window.dispatchEvent(new CustomEvent(COLLECTION_CLARIFICATION_EVENT, {
          detail: result,
        }))
        return
      }
      qc.invalidateQueries({ queryKey: queryKeys.jobs.all })
    },
  })
}

// ── Jobs ────────────────────────────────────────────────────────

export function useJobs(status?: string) {
  return useQuery({
    queryKey: queryKeys.jobs.list(status),
    queryFn: () => fetchJobs(status),
    // SSE handles real-time updates via query invalidation.
    // Polling is just a safety net — 15s for active jobs, 60s idle.
    refetchInterval: (query) => {
      const jobs: unknown = query.state.data
      const hasActive = Array.isArray(jobs) && jobs.some(
        (j: Job) => j.status === "running" || j.status === "pending"
      )
      return hasActive ? 15000 : 60000
    },
  })
}

export function useSystemStats() {
  return useQuery({
    queryKey: queryKeys.system,
    queryFn: fetchSystemStats,
    staleTime: 10 * 1000,
  })
}

// ── Workspaces ──────────────────────────────────────────────────

export function useWorkspaces() {
  return useQuery({
    queryKey: queryKeys.workspaces,
    queryFn: fetchWorkspaces,
    staleTime: 60 * 1000,
  })
}

// ── SSE Live Feed ───────────────────────────────────────────────

interface SSEEvent {
  type: string
  data: Record<string, unknown>
  timestamp: number
}

export function useSSE(url = "/api/events") {
  const qc = useQueryClient()
  const [events, setEvents] = useState<SSEEvent[]>([])
  const [connected, setConnected] = useState(false)
  const closeRef = useRef<(() => void) | null>(null)

  const connect = useCallback(() => {
    closeRef.current?.()
    // Reconnects after 3s with a fresh single-use ticket (lib/events).
    closeRef.current = openEventStream({
      onOpen: () => setConnected(true),
      onError: () => setConnected(false),
      reconnectMs: 3000,
      onMessage: (event) => {
        try {
          const parsed = JSON.parse(event.data) as SSEEvent
          setEvents(prev => [parsed, ...prev].slice(0, 100))

          // Invalidate relevant queries based on event type
          const type = parsed.type
          if (type === "lead_stored" || type === "lead_discovered") {
            qc.invalidateQueries({ queryKey: queryKeys.leads.all })
            qc.invalidateQueries({ queryKey: queryKeys.stats.all })
          }
          if (type === "job_completed" || type === "job_failed" || type === "job_started") {
            qc.invalidateQueries({ queryKey: queryKeys.jobs.all })
            qc.invalidateQueries({ queryKey: queryKeys.leads.all })
            qc.invalidateQueries({ queryKey: queryKeys.stats.all })
          }
          if (type === "job_progress") {
            qc.invalidateQueries({ queryKey: queryKeys.jobs.all })
          }
        } catch {
          // Ignore parse errors
        }
      },
    }, url)
  }, [url, qc])

  useEffect(() => {
    connect()
    return () => {
      closeRef.current?.()
    }
  }, [connect])

  return { events, connected }
}

// ── Providers ───────────────────────────────────────────────────

export type { Provider } from "@/features/settings/provider-client"

export function useProviders() {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => fetchProviderSettings(signal),
    staleTime: 60 * 1000,
  })
}

export interface LLMUsageProvider {
  provider: string
  model: string
  calls: number
  tokens: number
  daily_limit: number
  limit_label: string
  remaining: number
  pct: number
}

export interface LLMUsageData {
  providers: LLMUsageProvider[]
  today_calls: number
  today_tokens: number
  all_time_calls: number
  all_time_tokens: number
}

export function useLLMUsage() {
  return useQuery({
    queryKey: ["llm-usage"],
    queryFn: async (): Promise<LLMUsageData> => {
      const res = await fetch("/api/settings/llm-usage")
      return res.json()
    },
    refetchInterval: 30 * 1000, // refresh every 30s
  })
}

// ── Conversations ───────────────────────────────────────────────

export function useConversations() {
  return useQuery({
    queryKey: queryKeys.conversations.list(),
    queryFn: fetchConversations,
  })
}

export function useConversationMessages(id: string | null) {
  return useQuery({
    queryKey: id ? queryKeys.conversations.detail(id) : [],
    queryFn: () => (id ? fetchConversationMessages(id) : null),
    enabled: !!id,
  })
}

// ── Analytics ───────────────────────────────────────────────────

export function useAnalyticsOverview() {
  return useQuery({ queryKey: ["analytics", getActiveWorkspace(), "overview"], queryFn: ({signal})=>fetchAnalyticsOverview(signal), staleTime: 30_000 })
}
export function useAnalyticsPipeline() {
  return useQuery({ queryKey: ["analytics", getActiveWorkspace(), "pipeline"], queryFn: ({signal})=>fetchAnalyticsPipeline(signal), staleTime: 30_000 })
}
export function useAnalyticsCollection() {
  return useQuery({ queryKey: ["analytics", getActiveWorkspace(), "collection"], queryFn: ({signal})=>fetchAnalyticsCollection(signal), staleTime: 30_000 })
}
export function useAnalyticsEnrichment() {
  return useQuery({ queryKey: ["analytics", getActiveWorkspace(), "enrichment"], queryFn: ({signal})=>fetchAnalyticsEnrichment(signal), staleTime: 30_000 })
}
export function useAnalyticsLLM() {
  return useQuery({ queryKey: ["analytics", getActiveWorkspace(), "llm"], queryFn: ({signal})=>fetchAnalyticsLLM(signal), staleTime: 30_000 })
}
