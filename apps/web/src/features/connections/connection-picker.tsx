import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { ArrowRight, Database, Globe, Laptop, LoaderCircle, Server, Smartphone, Terminal, X } from "lucide-react"
import { openPairing } from "@/lib/deep-link-runtime"
import { mobileSession } from "@/lib/mobile-session"
import { connectTo, lastDesktopConnection, removeDesktopShortcut, savedServers } from "@/lib/native-connection"
import "./connections.css"
import { ServerInstaller } from "./server-install"
import { LauncherBrand, LauncherCommunity } from "./launcher-brand"
import { GlassSurface } from "./glass-surface"

export function ConnectionPicker() {
  const [address, setAddress] = useState("")
  const [installing, setInstalling] = useState(false)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [history, setHistory] = useState(savedServers)
  const [failedResume, setFailedResume] = useState("")
  const serverInput = useRef<HTMLInputElement>(null)
  const cloud = import.meta.env.VITE_OPENGTM_CLOUD_URL
  const engine = window.openGTMDesktop
  const mobile = mobileSession()
  const saved = history.filter(origin => !engine?.localEngine || origin !== "http://127.0.0.1:43123")
  useEffect(() => {
    const refresh = () => setHistory(savedServers())
    window.addEventListener("storage", refresh)
    return () => window.removeEventListener("storage", refresh)
  }, [])

  function removeShortcut(origin: string) {
    try {
      removeDesktopShortcut(origin)
      setHistory(savedServers())
      if (origin === address) setAddress("")
      if (failedResume === origin || origin === address) {
        setFailedResume("")
        setError("")
      }
      serverInput.current?.focus()
    } catch {
      setError("Could not update recent connections. Check your app storage and try again.")
    }
  }

  const open = useCallback(async (value: string, local = false, resume = false) => {
    setBusy(local ? "Starting the local engine…" : "Connecting…")
    setFailedResume("")
    if (!local) setAddress(value)
    setError("")
    try { await connectTo(local && engine ? await engine.startEngine() : value, local) }
    catch (reason) {
      if (resume) setFailedResume(value)
      setError(reason instanceof Error && reason.name === "TimeoutError" ? "Connection timed out. Check your network and server address, then retry." :
        reason instanceof TypeError ? "Could not reach the server. Check the address, certificate and allowed client origins." :
        reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Connection failed.")
      setBusy("")
    }
  }, [engine])
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || !new URLSearchParams(location.search).has("resume")) return
    resumed.current = true
    const last = lastDesktopConnection()
    if (last) void open(last.origin, last.managed, true)
  }, [open])
  function submit(event: FormEvent) { event.preventDefault(); void open(address) }
  if (installing) return <ServerInstaller back={() => setInstalling(false)} />
  return <main className="gtm-connections gtm-glass-backdrop launcher-layout">
    <LauncherBrand />
    <GlassSurface className="gtm-connect-panel launcher-workspace">
      <h1>Open a workspace</h1>
      {(engine?.localEngine || cloud || mobile) && <div className="launcher-destinations">
        {engine?.localEngine && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open("", true)}>
          <Laptop /><span><strong>This computer</strong>
            {engine.windows && <small>Run locally with WSL 2</small>}</span><ArrowRight /></button>}
        {cloud && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open(cloud)}>
          <Globe /><span><strong>OpenGTM Cloud</strong><small>{cloud}</small></span><ArrowRight /></button>}
        {mobile && <button type="button" disabled={!!busy} className="gtm-connect-row" onClick={() => openPairing()}>
          <Smartphone /><span><strong>Pair with a computer</strong><small>Use a code instead of your password</small></span><ArrowRight /></button>}
      </div>}
      <form onSubmit={submit}>
        <label htmlFor="gtm-server"><Server size={16} /> Connect to a server</label>
        <div><input required ref={serverInput} id="gtm-server" type="url" inputMode="url" placeholder="https://gtm.example.com" readOnly={!!busy}
          autoCapitalize="none" spellCheck={false} value={address} onChange={e => { setAddress(e.target.value); setError("") }} />
        <button type="submit" disabled={!!busy}>Connect</button></div>
      </form>
      {busy && <p role="status"><LoaderCircle className="animate-spin" size={16} />{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {error && failedResume && !saved.includes(failedResume) && (
        <button className="launcher-install" onClick={() => removeShortcut(failedResume)}>Stop reopening on launch</button>
      )}
      {engine?.installServer && <button disabled={!!busy} className="launcher-install" onClick={() => { setError(""); setInstalling(true) }}>
        <Terminal size={16} />Install on a server via SSH</button>}
      {saved.length > 0 && <section><h2>Recent connections</h2>{saved.map(origin =>
        <div className="launcher-recent" key={origin}>
          <button className="gtm-connect-row" disabled={!!busy} onClick={() => void open(origin)}>
            <Database size={18} /><span>{origin}</span><ArrowRight size={16} /></button>
          {engine && <button className="launcher-remove" disabled={!!busy} onClick={() => removeShortcut(origin)}
            aria-label={`Remove ${new URL(origin).host} from recent connections`}
            title="Remove from recent connections without signing out">
            <X size={16} aria-hidden="true" />
          </button>}
        </div>)}</section>}
    </GlassSurface>
    <LauncherCommunity />
  </main>
}
