import { useEffect, useState, type FormEvent } from "react"
import { ArrowLeft, Check, LoaderCircle } from "lucide-react"
import { connectTo, type ServerInstalled, type ServerInstall } from "@/lib/native-connection"
import { ConnectionHeader } from "./connection-header"
import { GlassSurface } from "./glass-surface"
import { useDarkCaption } from "./use-dark-caption"

const stages: Record<string,string> = {
  connect: "Connecting over SSH…", preflight: "Checking the server…", transfer: "Uploading OpenGTM…",
  build: "Building and starting services…", health: "Checking backend health…",
}

export function ServerInstaller({back}: {back: () => void}) {
  useDarkCaption()
  const desktop = window.openGTMDesktop!
  const [phase,setPhase] = useState("")
  const [auth,setAuth] = useState<ServerInstall["auth"]>("key")
  const [tls,setTLS] = useState<ServerInstall["tls"]>("caddy")
  const [result,setResult] = useState<ServerInstalled>()
  const [error,setError] = useState("")
  const [reveal,setReveal] = useState(false)
  useEffect(() => desktop.onInstallProgress(setPhase),[desktop])

  async function install(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const value = (key: string) => String(fields.get(key) ?? "").trim()
    const secret = form.elements.namedItem("secret") as HTMLInputElement
    const options = {host:value("host"),port:Number(value("port")),username:value("username"),origin:value("origin"),auth,tls,secret:secret.value}
    secret.value = ""
    setError(""); setPhase("connect")
    try { setResult(await desktop.installServer(options)) }
    catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method .*?: (?:Error: )?/, "") : "Installation failed.") }
    finally { options.secret = ""; setPhase("") }
  }
  async function connect() {
    if (!result) return
    setError(""); setPhase("open")
    try { await connectTo(result.origin) }
    catch { setError("The backend is running. Check DNS and HTTPS for " + result.origin + ", then retry."); setPhase("") }
  }
  return <main className="gtm-connections gtm-glass-backdrop dark ssh-page"><GlassSurface className="gtm-connect-panel ssh-panel">
    <ConnectionHeader>
      <button className="ssh-back" onClick={back} disabled={!!phase}><ArrowLeft size={16}/> Connections</button>
    </ConnectionHeader>
    <h1>{result ? "Server installed" : "Install on a server"}</h1>
    {result ? <section className="ssh-result">
      <p><Check size={16}/> {result.origin}</p>
      {result.token && <details onToggle={e=>setReveal(e.currentTarget.open)}><summary>First admin setup token</summary>{reveal && <code>{result.token}</code>}</details>}
      <button className="gtm-connect-row" onClick={()=>void connect()} disabled={!!phase}>Open workspace</button>
    </section> : <form onSubmit={install} className="ssh-install">
      <fieldset disabled={!!phase}>
        <label>SSH host<input name="host" required placeholder="server.example.com" autoCapitalize="none" spellCheck={false}/></label>
        <div className="ssh-pair"><label>Username<input name="username" required autoComplete="off" placeholder="deploy"/></label>
          <label>Port<input name="port" type="number" min="1" max="65535" required defaultValue="22"/></label></div>
        <label>Authentication<select aria-label="Authentication" value={auth} onChange={e=>setAuth(e.target.value as ServerInstall["auth"])}>
          <option value="key">Private key file</option><option value="password">Password</option></select></label>
        <label>{auth === "key" ? "Key passphrase (optional)" : "SSH password"}<input key={auth} name="secret" type="password" required={auth === "password"} autoComplete="off"/></label>
        <label>Workspace URL<input name="origin" required type="url" placeholder="https://gtm.example.com" spellCheck={false}/></label>
        <label>HTTPS<select aria-label="HTTPS" value={tls} onChange={e=>setTLS(e.target.value as ServerInstall["tls"])}>
          <option value="caddy">Set up with Caddy</option><option value="existing">Use my reverse proxy</option></select></label>
        <small>{tls === "caddy" ? "Point the domain at this Linux server and open ports 80 and 443." : "Route your HTTPS origin to 127.0.0.1:3000 on the server."} The SSH user needs Docker Compose access.</small>
        <button type="submit">Review installation</button>
      </fieldset>
    </form>}
    {phase && <p role="status"><LoaderCircle size={16} className="animate-spin"/>{stages[phase] || "Opening workspace…"}</p>}
    {error && <p role="alert">{error}</p>}
  </GlassSurface></main>
}
