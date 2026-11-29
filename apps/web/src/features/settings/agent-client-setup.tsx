import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { copyText } from "@/lib/insecure-context"
import { connection, managedLocal } from "@/lib/native-connection"
import { toast } from "@/lib/notify"
import { agentConfig, mcpEndpoint, toolsCommand } from "./agent-config.mjs"

const clients = {
  claude: { name: "Claude Code", location: "Merge this entry into your project’s .mcp.json." },
  codex: { name: "Codex", location: "Add this table to your Codex config.toml." },
  cursor: { name: "Cursor", location: "Merge this entry into your project’s .cursor/mcp.json." },
  vscode: { name: "VS Code", location: "Merge this entry into .vscode/mcp.json." },
  terminal: { name: "Terminal", location: "Run this command to list the tools available to your credential." }
}
type Client = keyof typeof clients

export function AgentClientSetup() {
  const clientId = useId()
  const origin = connection ?? window.location.origin
  const [endpoint, setEndpoint] = useState(origin + "/mcp")
  const [client, setClient] = useState<Client>("claude")
  const [copyFailed, setCopyFailed] = useState(false)
  let target = ["--profile", "local"]
  let error = ""
  if (!managedLocal) {
    try { target = ["--endpoint", mcpEndpoint(endpoint)] }
    catch { error = "Enter an HTTPS MCP URL or a localhost HTTP URL without credentials, a query, or a fragment." }
  }
  const exe = window.openGTMDesktop?.agentCliPath ?? "opengtm"
  const snippet = error ? "" : client === "terminal"
    ? toolsCommand(exe, target, !!window.openGTMDesktop?.agentCliPath || navigator.platform.startsWith("Win"))
    : agentConfig(client, exe, [...target, "mcp"])
  return <details className="rounded-md border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Connect a client</summary>
    <div className="mt-3 grid gap-3">
      {managedLocal ? <p>Uses the running OpenGTM engine on this Windows computer.</p> : <>
        <label className="grid gap-1">MCP endpoint
          <Input type="url" value={endpoint} onChange={e => { setEndpoint(e.target.value); setCopyFailed(false) }} spellCheck={false} />
        </label>
        <p className="text-muted-foreground">Connected to {origin}. Confirm the MCP URL with your server administrator. Self-hosted servers must enable the MCP gateway.</p>
        {error && <p role="alert">{error}</p>}
      </>}
      <div className="grid gap-1"><label htmlFor={clientId}>Client</label>
        <select id={clientId} value={client} onChange={e => { setClient(e.target.value as Client); setCopyFailed(false) }}
          className="h-9 rounded-md border bg-background px-2 text-foreground">
          {Object.entries(clients).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}
        </select>
      </div>
      <p>Set <code>OPENGTM_MCP_TOKEN</code> in the environment that starts {client === "terminal" ? "your terminal command" : clients[client].name}.
        {!window.openGTMDesktop?.agentCliPath && <> Put the OpenGTM CLI on that machine’s PATH.</>}</p>
      {snippet && <>
        <p>{clients[client].location}</p>
        <pre tabIndex={0} aria-label="Client setup" className="max-w-full overflow-x-auto rounded-md bg-muted p-3 text-xs">{snippet}</pre>
        <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={async () => {
          const copied = await copyText(snippet)
          setCopyFailed(!copied)
          if (copied) toast.success(client === "terminal" ? "Command copied" : "Configuration copied")
        }}>{client === "terminal" ? "Copy command" : "Copy configuration"}</Button>
        {copyFailed && <p role="status">Select the text above and copy it manually.</p>}
      </>}
    </div>
  </details>
}
