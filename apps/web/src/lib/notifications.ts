import { useQuery } from "@tanstack/react-query"
import { fetchJobs } from "./api"
import { useAuth } from "./auth-context"
import { getActiveWorkspace } from "./auth"
import { fetchWorkbooks } from "./workbook-api"
import { buildNotifications, type AppNotification } from "./notification-items"

export type { AppNotification } from "./notification-items"

async function fetchRecentSignals(): Promise<unknown> {
  const response = await fetch("/api/signals?limit=200")
  if (!response.ok) throw new Error(`Could not load recent signals (${response.status})`)
  return response.json()
}

export function useNotifications() {
  const { activeWorkspaceId } = useAuth()
  return useQuery<AppNotification[]>({
    queryKey: ["notifications", activeWorkspaceId],
    enabled: !!activeWorkspaceId,
    refetchInterval: 30_000,
    queryFn: async () => {
      const workspaceId = activeWorkspaceId
      if (!workspaceId || getActiveWorkspace() !== workspaceId) throw new Error("Workspace changed while loading notifications")
      const [jobs, workbooks, signals] = await Promise.all([
        fetchJobs(), fetchWorkbooks(), fetchRecentSignals(),
      ])
      if (getActiveWorkspace() !== workspaceId) throw new Error("Workspace changed while loading notifications")
      return buildNotifications(jobs, workbooks, signals, workspaceId)
    },
  })
}
