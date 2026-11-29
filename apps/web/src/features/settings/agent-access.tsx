import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useConfirm } from "@/components/dialog-provider"
import { useAuth } from "@/lib/auth-context"
import { copyText } from "@/lib/insecure-context"
import { toast } from "@/lib/notify"
import { AgentClientSetup } from "./agent-client-setup"

interface Grant { id: string; name: string; prefix: string; capabilities: string[]; revoked_at: string | null }
const endpoint = "/api/mcp/tokens"

export function AgentAccess() {
  const { activeWorkspaceId, user } = useAuth()
  return activeWorkspaceId && user ? <WorkspaceGrants key={activeWorkspaceId + ":" + user.id} workspace={activeWorkspaceId} /> : null
}

function WorkspaceGrants({ workspace }: { workspace: string }) {
  const [name, setName] = useState("")
  const [token, setToken] = useState("")
  const [manualCopy, setManualCopy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const confirm = useConfirm()
  const headers = { "X-Workspace-Id": workspace, "Content-Type": "application/json" }
  const grants = useQuery({
    queryKey: ["agent-access", workspace], retry: false,
    queryFn: async ({ signal }): Promise<Grant[]> => {
      const res = await fetch(endpoint, { headers, signal })
      if (!res.ok) throw new Error(res.status === 403 ? "Workspace administrator access is required." : "Could not load agent access.")
      return res.json()
    }
  })
  async function change(id?: string) {
    if (id && !await confirm({ title: "Revoke agent access?", description: "This credential will stop authorizing new calls.", confirmLabel: "Revoke", destructive: true })) return
    setBusy(true)
    setError("")
    try {
      const res = id ? await fetch(endpoint + "/" + encodeURIComponent(id), { method: "DELETE", headers }) :
        await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
          name: name.trim(), capabilities: ["records:read"], ttl_days: 30
        }) })
      if (!res.ok) throw new Error("Request failed (HTTP " + res.status + ").")
      setManualCopy(false)
      if (!id) { setToken((await res.json()).token); setName("") }
      else setToken("")
      await grants.refetch()
    } catch (e) { setError(e instanceof Error ? e.message : "Request failed.") }
    finally { setBusy(false) }
  }
  return <Card><CardHeader><CardTitle>Agent access</CardTitle>
    <CardDescription>Create a 30-day credential to read accepted Company fields in this workspace.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {grants.isPending ? <p role="status">Loading credentials…</p> : grants.isError ?
        <p role="alert">{grants.error.message}</p> : <>
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void change() }}>
          <label className="grid gap-1 text-sm">Agent name<Input value={name} onChange={e => setName(e.target.value)} required maxLength={200} /></label>
          <Button type="submit" disabled={busy || !name.trim()}>Create read credential</Button>
        </form>
        {token && <div className="space-y-2 rounded-md border p-3 text-sm">
          <p>Copy the credential into your agent’s OPENGTM_MCP_TOKEN environment variable.</p>
          <Button variant="outline" onClick={async () => {
            if (await copyText(token)) toast.success("Credential copied")
            else setManualCopy(true)
          }}>Copy credential</Button>
          {manualCopy && <label className="grid gap-1">Select and copy your credential
            <Input readOnly autoComplete="off" value={token} onFocus={event => event.target.select()} />
          </label>}
          <Button variant="ghost" onClick={() => setToken("")}>Dismiss</Button>
        </div>}
        {grants.data.filter(g => !g.revoked_at).map(g => <div key={g.id} className="flex items-center justify-between gap-2 text-sm">
          <div><strong>{g.name || g.prefix}</strong><div className="text-xs text-muted-foreground">{g.capabilities.join(", ")}</div></div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void change(g.id)}>Revoke</Button>
        </div>)}
        <AgentClientSetup />
      </>}
      {error && <p role="alert">{error}</p>}
    </CardContent></Card>
}
