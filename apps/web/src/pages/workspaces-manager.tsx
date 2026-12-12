import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useConfirm } from "@/components/dialog-provider"
import { ErrorState } from "@/components/states"
import { toast } from "@/lib/notify"
import {
  Plus,
  Trash2,
  Check,
  ArrowRight,
  Loader2
} from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PageHeader } from "@/design-system/patterns/workbench"
import { useAuth } from "@/lib/auth-context"

interface WorkspaceItem {
  id: string
  owner_id: number | null
  name: string
  slug: string
  description: string
  icon: string
  leads_count: number
  is_active: boolean
  created_at: number
}

export default function WorkspacesManagerPage() {
  const { switchWorkspace, activeWorkspaceId, refreshWorkspaces, user } = useAuth()
  const confirm = useConfirm()
  const list = useQuery({
    queryKey: ["workspace-manager", user?.id],
    queryFn: async ({ signal }): Promise<WorkspaceItem[]> => {
      const response = await fetch("/api/workspaces", { signal })
      if (!response.ok) throw new Error("Could not load workspaces.")
      const data = await response.json()
      if (!Array.isArray(data?.workspaces) || data.workspaces.some((ws: WorkspaceItem) => !ws?.id || typeof ws.name !== "string")) {
        throw new Error("Invalid workspace list.")
      }
      return data.workspaces
    },
    retry: false,
  })
  const workspaces = list.data ?? []
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState("")
  const [newDesc, setNewDesc] = useState("")
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    await Promise.all([
      list.refetch(),
      refreshWorkspaces().catch(() => toast.error("Could not refresh the workspace switcher.")),
    ])
  }

  const handleCreate = async () => {
    if (creating || busy) return
    if (!newName.trim()) {
      toast.error("Enter workspace name")
      return
    }
    setCreating(true)
    try {
      const response = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim(), description: newDesc.trim() })
      })
      if (!response.ok) {
        toast.error(response.status === 409 ? "That workspace name is taken. Choose another name."
          : response.status === 403 ? "You do not have permission to create a workspace."
          : "Could not create the workspace. Please try again.")
        return
      }
      const created = await response.json()
      if (!created?.id) throw new Error("Unconfirmed creation")
      toast.success(`Workspace "${newName.trim()}" created`)
      setNewName("")
      setNewDesc("")
      setShowCreate(false)
      await refresh()
    } catch {
      toast.error("Could not confirm creation. Check the workspace list before retrying.")
      await list.refetch()
    } finally {
      setCreating(false)
    }
  }

  const switchTo = async (id: string) => {
    setBusy(true)
    try {
      if (await switchWorkspace(id)) toast.success("Workspace switched")
    } catch {
      toast.error("Failed to switch")
    } finally {
      setBusy(false)
    }
  }

  const deleteWs = async (workspace: WorkspaceItem) => {
    if (!await confirm({ title: `Delete workspace “${workspace.name}”?`, description: "Its data will be deleted. This cannot be undone.", confirmLabel: "Delete workspace", destructive: true })) return
    setBusy(true)
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}`, { method: "DELETE" })
      if (!res.ok) {
        toast.error(res.status === 403 ? "Only an owner can delete this workspace." : "Could not delete the workspace.")
        return
      }
      toast.success("Workspace deleted")
      await refresh()
    } catch {
      toast.error("Could not confirm deletion. Check the workspace list before retrying.")
      await list.refetch()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workbench-page">
      <PageHeader
        title="Workspaces"
        actions={
          <Button
            size="sm"
            onClick={() => setShowCreate(!showCreate)}
            aria-expanded={showCreate}
            disabled={creating || busy || list.isPending}
          >
            <Plus /> New workspace
          </Button>
        }
      />
      <div className="space-y-4 max-w-3xl px-[var(--gtm-content-inset)] py-4">
        {/* Create Form */}
        {showCreate && (
          <Card>
            <CardContent>
              <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void handleCreate() }}>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="workspace-name" className="text-xs">Name</Label>
                    <Input
                      id="workspace-name" autoFocus required
                      disabled={creating}
                      placeholder="e.g. Acme Corp"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="workspace-description" className="text-xs">Description</Label>
                    <Input
                      id="workspace-description"
                      disabled={creating}
                      placeholder="Optional"
                      value={newDesc}
                      onChange={(e) => setNewDesc(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    type="submit"
                    disabled={creating || busy || !newName.trim()}
                    className="h-7 text-xs gap-1"
                  >
                    {creating ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Plus className="size-3" />
                    )}
                    Create
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button" onClick={() => setShowCreate(false)}
                    disabled={creating}
                    className="h-7 text-xs"
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        {workspaces.length > 1 && (
          <p className="text-sm text-muted-foreground">
            {workspaces.length} workspaces
            {workspaces.every(ws => Number.isFinite(ws.leads_count)) && (
              <> · {workspaces.reduce((sum, ws) => sum + ws.leads_count, 0).toLocaleString()} total leads</>
            )}
          </p>
        )}

        {/* Workspace List */}
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isPending ? (
          <div className="text-sm text-muted-foreground py-8 text-center">
            Loading...
          </div>
        ) : !workspaces.length ? (
          <p className="text-sm text-muted-foreground py-8 text-center">No workspaces yet</p>
        ) : (
          <ul className="divide-y divide-border" aria-label="Workspaces">
            {workspaces.map((ws) => (
              <li key={ws.id} className="flex items-center gap-3 py-3" aria-current={ws.id === activeWorkspaceId ? "true" : undefined}>
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-sm font-medium">{ws.icon || ws.name[0]}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium [overflow-wrap:anywhere]" title={ws.slug}>{ws.name}</div>
                  {Number.isFinite(ws.leads_count) && (
                    <span className="text-xs text-muted-foreground">
                      {ws.leads_count.toLocaleString()} {ws.leads_count === 1 ? "lead" : "leads"}
                    </span>
                  )}
                </div>
                {ws.id === activeWorkspaceId && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Check className="size-3.5" /> Active
                  </span>
                )}
                <div className="flex items-center gap-1">
                  {ws.id !== activeWorkspaceId && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => switchTo(ws.id)}
                      disabled={busy || creating}
                      aria-label={`Switch to ${ws.name}`}
                    >
                      <ArrowRight className="size-3" /> Switch
                    </Button>
                  )}
                  {ws.slug !== "main" && ws.owner_id != null && ws.owner_id === user?.id && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete workspace ${ws.name}`}
                      disabled={busy || creating}
                      onClick={() => deleteWs(ws)}
                    >
                      <Trash2 className="size-3 text-muted-foreground" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
