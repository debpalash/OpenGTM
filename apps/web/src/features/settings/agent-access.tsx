import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { List, ListRow } from "@/design-system/patterns/workbench"
import { Group, Row, Actions } from "./settings-ui"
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
  return <Group>
      {grants.isPending ? <p role="status">Loading credentials…</p> : grants.isError ?
        <p role="alert">{grants.error.message}</p> : <>
        <form onSubmit={e => { e.preventDefault(); void change() }}>
          <Row label="Agent name" htmlFor="agent-name" hint="Read accepted company fields for 30 days in this workspace.">
            <div className="settings-inline">
              <Input id="agent-name" value={name} onChange={e => setName(e.target.value)} required maxLength={200} />
              <Button type="submit" disabled={busy || !name.trim()}>Create credential</Button>
            </div>
          </Row>
        </form>
        {token && <div className="settings-callout space-y-2">
          <p>Copy the credential into your agent’s OPENGTM_MCP_TOKEN environment variable.</p>
          <Actions>
            <Button variant="outline" onClick={async () => {
              if (await copyText(token)) toast.success("Credential copied")
              else setManualCopy(true)
            }}>Copy credential</Button>
            <Button variant="ghost" onClick={() => setToken("")}>Dismiss</Button>
          </Actions>
          {manualCopy && <label className="grid gap-1">Select and copy your credential
            <Input readOnly autoComplete="off" value={token} onFocus={event => event.target.select()} />
          </label>}
        </div>}
        <List label="Agent credentials">{grants.data.filter(g => !g.revoked_at).map(g => <ListRow key={g.id}
          title={g.name || g.prefix} detail={g.capabilities.join(", ")}
          trailing={<Button variant="ghost" disabled={busy} aria-label={`Revoke ${g.name || g.prefix}`} onClick={() => void change(g.id)}>Revoke</Button>} />)}</List>
        <AgentClientSetup />
      </>}
      {error && <p role="alert" className="settings-error">{error}</p>}
  </Group>
}
