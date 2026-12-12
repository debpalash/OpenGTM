import { useConfirm } from "@/components/dialog-provider"
import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "react-router-dom"
import { Globe, Loader2 } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { getActiveWorkspace } from "@/lib/auth"
import { toast } from "@/lib/notify"
import { fetchRecordPage } from "@/lib/records"

export interface GlobalDemo {
  inside: boolean
  installed: boolean
  busy: boolean
  openDemo: (target: "companies" | "amazon") => Promise<void>
  updateProfiles: () => Promise<void>
  removeDemo: () => Promise<void>
}

// The menu and first visit share one install/switch operation, including its pending state.
export function useGlobalDemo(): GlobalDemo {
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

  async function removeDemo() {
    if (busy || !inside || !demo) return
    if (!await confirm({ title: "Remove demo workspace?", description: "This deletes your demo edits permanently.", confirmLabel: "Remove demo", destructive: true })) return
    setBusy(true)
    try {
      const fallback = workspaces.find(w => w.id !== demo.id)
      if (!fallback) throw new Error("Create another workspace before removing this demo.")
      const res = await fetch(`/api/workspaces/${demo.id}`, { method: "DELETE" })
      if (!res.ok) throw new Error((await res.json()).detail || "Could not remove demo")
      await switchWorkspace(fallback.id)
      await refreshWorkspaces()
      toast.success("Global 100 demo removed")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Demo workspace unavailable")
    } finally {
      setBusy(false)
    }
  }

  async function openDemo(target: "companies" | "amazon") {
    if (busy || inside) return
    const from = window.location.href
    const stillHere = (workspace: string | null) =>
      window.location.href === from && getActiveWorkspace() === workspace
    setBusy(true)
    let id = demo?.id
    try {
      if (!id) {
        const res = await fetch("/api/workspaces/demo/global-100", { method: "POST" })
        if (!res.ok) throw new Error(res.status === 404 ? "Update this server to install the demo." : (await res.json()).detail || "Could not install demo")
        id = (await res.json()).id as string
      }
      if (!stillHere(activeWorkspaceId) || !await switchWorkspace(id) || !stillHere(id)) return
      if (target === "amazon") {
        // Record IDs belong to the installed workspace. Never look one up before the switch.
        const page = await fetchRecordPage("company", { search: "amazon.com", limit: 10 })
        if (!stillHere(id)) return
        const amazon = page.records.find(record => record.fields.domain === "amazon.com")
        if (amazon) {
          navigate(`/companies?record=${encodeURIComponent(amazon.id)}`)
          toast.success("Open Outreach brief to review the source, or Draft outreach to edit.")
        } else {
          navigate("/companies")
          toast.info("Couldn’t find amazon.com in this demo. Choose another company to review its brief.")
        }
      } else {
        navigate("/companies")
        toast.success("Global 100 demo opened")
      }
    } catch (error) {
      if (id && stillHere(id)) {
        navigate("/companies?q=Amazon")
        toast.error("The demo opened, but Amazon’s brief could not be loaded. Select the company to try again.")
      } else if (stillHere(activeWorkspaceId)) {
        toast.error(error instanceof Error ? error.message : "Demo workspace unavailable")
      }
    } finally {
      setBusy(false)
    }
  }

  return { inside, installed: !!demo, busy, openDemo, updateProfiles, removeDemo }
}

export function GlobalDemoAction({ demo }: { demo: GlobalDemo }) {
  const { inside, busy, openDemo, updateProfiles, removeDemo } = demo
  return <>
    {inside && <Button variant="outline" disabled={busy} onClick={() => void updateProfiles()}>Update demo profiles</Button>}
    {inside && <Link to="/outreach" className={buttonVariants({ variant: "outline" })}>Review outreach</Link>}
    <Button variant="outline" onClick={() => void (inside ? removeDemo() : openDemo("companies"))} disabled={busy}
      title={inside ? "Delete the Global 100 demo workspace and its edits" : "Separate demo workspace with 100 companies by revenue · Fortune Global 500, 2026"}>
      {busy ? <Loader2 className="animate-spin" /> : <Globe />}
      {inside ? "Remove demo workspace" : demo.installed ? "Open Global 100 demo" : "Install Global 100 demo"}
    </Button>
  </>
}
