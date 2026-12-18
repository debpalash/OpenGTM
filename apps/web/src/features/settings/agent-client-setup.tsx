import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
import { Input } from "@/components/ui/input"
import { SectionDisclosure } from "@/components/section-disclosure"
import { Row } from "./settings-ui"
import { copyText } from "@/lib/insecure-context"
import { connection, managedLocal } from "@/lib/native-connection"
import { toast } from "@/lib/notify"
import { agentConfig, mcpEndpoint, toolsCommand } from "./agent-config.mjs"

const clients = {
  claude: { name: "Claude Code", location: "Merge into the project’s .mcp.json." },
  codex: { name: "Codex", location: "Add to Codex config.toml." },
  cursor: { name: "Cursor", location: "Merge into .cursor/mcp.json." },
  vscode: { name: "VS Code", location: "Merge into .vscode/mcp.json." },
  terminal: { name: "Terminal", location: "List authorized tools:" }
}
type Client = keyof typeof clients

export function AgentClientSetup() {
  const clientId = useId()
  const endpointId = useId()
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
  return <SectionDisclosure label="Connect a client">
    <div className="grid gap-1">
      {managedLocal ? <p className="settings-hint">Local Windows engine</p> : <>
        <Row label="MCP endpoint" htmlFor={endpointId} hint={<>Server: {origin}. Verify the URL with your admin. Self-hosting requires the MCP gateway.</>}>
          <Input id={endpointId} type="url" value={endpoint} onChange={e => { setEndpoint(e.target.value); setCopyFailed(false) }} spellCheck={false} />
        </Row>
        {error && <p role="alert" className="settings-error">{error}</p>}
      </>}
      <Row label="Client" htmlFor={clientId}>
        <NativeSelect id={clientId} value={client} onChange={e => { setClient(e.target.value as Client); setCopyFailed(false) }}>
          {Object.entries(clients).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}
        </NativeSelect>
      </Row>
      <p className="settings-hint">Set <code>OPENGTM_MCP_TOKEN</code> in the {clients[client].name} environment.
        {!window.openGTMDesktop?.agentCliPath && <> Add the OpenGTM CLI to PATH.</>}</p>
      {snippet && <>
        <p className="settings-hint mt-2">{clients[client].location}</p>
        <pre tabIndex={0} aria-label="Client setup" className="max-w-full overflow-x-auto rounded-md bg-[var(--gtm-well)] p-3 text-xs">{snippet}</pre>
        <Button type="button" variant="outline" className="mt-1 justify-self-start" onClick={async () => {
          const copied = await copyText(snippet)
          setCopyFailed(!copied)
          if (copied) toast.success(client === "terminal" ? "Command copied" : "Configuration copied")
        }}>{client === "terminal" ? "Copy command" : "Copy configuration"}</Button>
        {copyFailed && <p role="status" className="settings-hint">Select the text above and copy it manually.</p>}
      </>}
    </div>
  </SectionDisclosure>
}
