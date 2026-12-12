import { useConfirm } from "@/components/dialog-provider"
import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "react-router-dom"
import { Globe, Loader2 } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { toast } from "@/lib/notify"

export function GlobalDemoAction() {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const { activeWorkspaceId, workspaces, user, switchWorkspace, refreshWorkspaces } = useAuth()
  const demo = workspaces.find(w => w.id.startsWith("demo100-") && w.owner_id === user?.id)
  const inside = !!demo && demo.id === activeWorkspaceId
  const [busy, setBusy] = useState(false)

  const client = useQueryClient()
  async function updateProfiles() {
    setBusy(true)
    try {
      const res = await fetch("/api/workspaces/demo/global-100", { method: "POST" })
      if (!res.ok) throw new Error("Could not update demo profiles")
      await client.invalidateQueries({ queryKey: ["records"] })
      await client.invalidateQueries({ queryKey: ["record-inspect"] })
      toast.success("Company profiles updated")
    } catch (error) { toast.error(error instanceof Error ? error.message : "Update failed") }
    finally { setBusy(false) }
  }

  async function run() {
    if (busy) return
    if (inside && !await confirm({ title: "Remove demo workspace?", description: "This deletes your demo edits permanently.", confirmLabel: "Remove demo", destructive: true })) return
    setBusy(true)
    try {
      if (inside && demo) {
        const fallback = workspaces.find(w => w.id !== demo.id)
        if (!fallback) throw new Error("Create another workspace before removing this demo.")
        const res = await fetch(`/api/workspaces/${demo.id}`, { method: "DELETE" })
        if (!res.ok) throw new Error((await res.json()).detail || "Could not remove demo")
        await switchWorkspace(fallback.id)
        await refreshWorkspaces()
        toast.success("Global 100 demo removed")
      } else {
        let id = demo?.id
        if (!id) {
          const res = await fetch("/api/workspaces/demo/global-100", { method: "POST" })
          if (!res.ok) throw new Error(res.status === 404 ? "Update this server to install the demo." : (await res.json()).detail || "Could not install demo")
          id = (await res.json()).id as string
        }
        if (await switchWorkspace(id)) {
          navigate("/companies")
          toast.success("Global 100 demo opened")
        }
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Demo workspace unavailable")
    } finally {
      setBusy(false)
    }
  }

  return <>
    {inside && <Button variant="outline" disabled={busy} onClick={() => void updateProfiles()}>Update demo profiles</Button>}
    {inside && <Link to="/outreach" className={buttonVariants({ variant: "outline" })}>Review outreach</Link>}
    <Button variant="outline" onClick={() => void run()} disabled={busy}
      title={inside ? "Delete the Global 100 demo workspace and its edits" : "Separate demo workspace with 100 companies by revenue · Fortune Global 500, 2026"}>
      {busy ? <Loader2 className="animate-spin" /> : <Globe />}
      {inside ? "Remove demo workspace" : demo ? "Open Global 100 demo" : "Install Global 100 demo"}
    </Button>
  </>
}
