import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useConfirm } from "@/components/dialog-provider"
import { ErrorState } from "@/components/states"
import { toast } from "@/lib/notify"
import { Plus, Check, Loader2, MoreHorizontal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { List, ListRow, PageContent, PageHeader } from "@/design-system/patterns/workbench"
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
      toast.success(`${newName.trim()} created`)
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
      if (await switchWorkspace(id)) toast.success("Switched")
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
      toast.success("Deleted")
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
            onClick={() => setShowCreate(!showCreate)}
            aria-expanded={showCreate}
            disabled={creating || busy || list.isPending}
          >
            <Plus /> New workspace
          </Button>
        }
      />
      <PageContent>
        {showCreate && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void handleCreate() }}>
            <div className="min-w-48 flex-1 space-y-1">
              <Label htmlFor="workspace-name" className="text-[0.8125rem] font-normal text-muted-foreground">Name</Label>
              <Input
                id="workspace-name" autoFocus required
                disabled={creating}
                placeholder="e.g. Acme Corp"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="min-w-48 flex-1 space-y-1">
              <Label htmlFor="workspace-description" className="text-[0.8125rem] font-normal text-muted-foreground">Description</Label>
              <Input
                id="workspace-description"
                disabled={creating}
                placeholder="Optional"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={creating || busy || !newName.trim()}>
              {creating && <Loader2 className="animate-spin" />}
              Create
            </Button>
            <Button variant="ghost" type="button" onClick={() => setShowCreate(false)} disabled={creating}>
              Cancel
            </Button>
          </form>
        )}

        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isPending ? (
          <div className="space-y-2" role="status" aria-label="Loading workspaces">
            {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-11" />)}
          </div>
        ) : !workspaces.length ? (
          <p className="text-sm text-muted-foreground">No workspaces yet</p>
        ) : (
          <List label="Workspaces">
            {workspaces.map((ws) => {
              const current = ws.id === activeWorkspaceId
              const canDelete = ws.slug !== "main" && ws.owner_id != null && ws.owner_id === user?.id
              return (
                <ListRow key={ws.id}
                  icon={<span aria-hidden="true" className="grid size-6 place-items-center rounded-md bg-muted text-xs font-medium">{ws.icon || ws.name[0]}</span>}
                  title={ws.name}
                  detail={Number.isFinite(ws.leads_count) ? `${ws.leads_count.toLocaleString()} ${ws.leads_count === 1 ? "lead" : "leads"}` : undefined}
                  onClick={current ? undefined : () => void switchTo(ws.id)}
                  meta={current ? <span className="inline-flex items-center gap-1"><Check className="size-3.5" aria-hidden="true" />Current</span> : undefined}
                  trailing={(!current || canDelete) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Actions for ${ws.name}`} disabled={busy || creating} />}>
                        <MoreHorizontal aria-hidden="true" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {!current && <DropdownMenuItem aria-label={`Switch to ${ws.name}`} onClick={() => void switchTo(ws.id)}>Switch</DropdownMenuItem>}
                        {canDelete && <DropdownMenuItem variant="destructive" aria-label={`Delete workspace ${ws.name}`} onClick={() => void deleteWs(ws)}>Delete</DropdownMenuItem>}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )} />
              )
            })}
          </List>
        )}
      </PageContent>
    </div>
  )
}
