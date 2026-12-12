import { useMutation } from "@tanstack/react-query"
import { getActiveWorkspace } from "./auth"
import { toast } from "./notify"
import { queryClient, queryKeys } from "./query-client"

type TaskAction = "cancel" | "retry" | "remove" | "delete"

const success = {
  cancel: "Cancellation requested", retry: "Task queued for retry",
  remove: "Task removed (leads kept)", delete: "Task and leads deleted",
}

async function writeTask(id: string, action: TaskAction) {
  const removing = action === "delete" || action === "remove"
  const suffix = removing ? "?keep_leads=" + (action === "remove") : "/" + action
  const response = await fetch("/api/jobs/" + encodeURIComponent(id) + suffix, {
    method: removing ? "DELETE" : "POST",
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.ok !== true) {
    throw new Error(typeof result?.detail === "string" ? result.detail : "Could not confirm the task update. Refresh and try again.")
  }
}

function refreshTasks(action: TaskAction) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.jobs.all })
  void queryClient.invalidateQueries({ queryKey: ["notifications"] })
  if (action === "delete") {
    void queryClient.invalidateQueries({ queryKey: queryKeys.leads.all })
    void queryClient.invalidateQueries({ queryKey: queryKeys.stats.all })
  }
}

export function useTaskAction(id: string) {
  return useMutation({ mutationFn: (action: TaskAction) => updateTask(id, action) })
}

async function updateTask(id: string, action: TaskAction): Promise<boolean> {
  const workspace = getActiveWorkspace()
  try {
    await writeTask(id, action)
    if (workspace !== getActiveWorkspace()) return false
    toast.success(success[action])
    return true
  } catch (error) {
    if (workspace === getActiveWorkspace()) {
      toast.error(error instanceof Error ? error.message : "Task update failed")
    }
    return false
  } finally {
    if (workspace === getActiveWorkspace()) refreshTasks(action)
  }
}

export async function clearTasks(tasks: { id: string }[], action: "delete" | "remove") {
  const workspace = getActiveWorkspace()
  let cleared = 0
  // Bound simultaneous deletes and never continue a batch in a different workspace.
  for (let i = 0; i < tasks.length; i += 5) {
    if (workspace !== getActiveWorkspace()) return
    const results = await Promise.allSettled(tasks.slice(i, i + 5).map(task => writeTask(task.id, action)))
    cleared += results.filter(result => result.status === "fulfilled").length
  }
  if (workspace !== getActiveWorkspace()) return
  refreshTasks(action)
  if (cleared === tasks.length) toast.success(cleared === 1 ? "Cleared 1 task" : `Cleared ${cleared} tasks`)
  else toast.error(`Confirmed ${cleared} of ${tasks.length} task removals. Check the refreshed list before retrying.`)
}
