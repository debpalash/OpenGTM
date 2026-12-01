import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { ArrowRight, Database, Globe, Laptop, LoaderCircle, Server, Smartphone } from "lucide-react"
import { openPairing } from "@/lib/deep-link-runtime"
import { mobileSession } from "@/lib/mobile-session"
import { connectTo, lastDesktopConnection, savedServers } from "@/lib/native-connection"
import "./connections.css"
import { ServerInstaller } from "./server-install"
import { LauncherBrand, LauncherCommunity } from "./launcher-brand"
import { GlassSurface } from "./glass-surface"

export function ConnectionPicker() {
  const [address, setAddress] = useState("")
  const [installing, setInstalling] = useState(false)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const cloud = import.meta.env.VITE_OPENGTM_CLOUD_URL
  const saved = savedServers()
  const engine = window.openGTMDesktop
  const open = useCallback(async (value: string, local = false) => {
    setBusy(local ? "Starting the local engine…" : "Connecting…")
    setError("")
    try { await connectTo(local && engine ? await engine.startEngine() : value, local) }
    catch (reason) {
      setError(reason instanceof TypeError ? "Could not reach the server. Check the address, certificate and allowed client origins." :
        reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Connection failed.")
      setBusy("")
    }
  }, [engine])
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || !new URLSearchParams(location.search).has("resume")) return
    resumed.current = true
    const last = lastDesktopConnection()
    if (last) void open(last.origin, last.managed)
  }, [open])
  function submit(event: FormEvent) { event.preventDefault(); void open(address) }
  if (installing) return <ServerInstaller back={() => setInstalling(false)} />
  return <main className="gtm-connections gtm-glass-backdrop launcher-layout">
    <LauncherBrand />
    <GlassSurface className="gtm-connect-panel launcher-workspace">
      <h1>Open a workspace</h1>
      <div className="launcher-destinations">
      {engine?.localEngine && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open("", true)}>
        <Laptop /><span><strong>This computer</strong></span><ArrowRight /></button>}
      {cloud && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open(cloud)}>
        <Globe /><span><strong>OpenGTM Cloud</strong><small>{cloud}</small></span><ArrowRight /></button>}
      {engine?.installServer && <button disabled={!!busy} className="gtm-connect-row" onClick={() => setInstalling(true)}>
        <Server /><span>Install on a server via SSH</span><ArrowRight /></button>}
      {mobileSession() && <button type="button" disabled={!!busy} className="gtm-connect-row" onClick={() => openPairing()}>
        <Smartphone /><span><strong>Pair with a computer</strong><small>Use a code instead of your password</small></span><ArrowRight /></button>}
      </div>
      <form onSubmit={submit}>
        <label htmlFor="gtm-server"><Server size={16} /> Connect to a server</label>
        <div><input required id="gtm-server" type="url" inputMode="url" placeholder="https://gtm.example.com"
          autoCapitalize="none" spellCheck={false} value={address} onChange={e => setAddress(e.target.value)} />
        <button type="submit" disabled={!!busy}>Connect</button></div>
      </form>
      {saved.length > 0 && <section><h2>Recent connections</h2>{saved.map(origin =>
        <button className="gtm-connect-row" disabled={!!busy} key={origin} onClick={() => void open(origin, !!engine?.localEngine && origin === "http://127.0.0.1:43123")}>
          <Database size={18} /><span>{origin}</span><ArrowRight size={16} /></button>)}</section>}
      {busy && <p role="status"><LoaderCircle className="animate-spin" size={16} />{busy}</p>}
      {error && <p role="alert">{error}</p>}
    </GlassSurface>
    <LauncherCommunity />
  </main>
}
