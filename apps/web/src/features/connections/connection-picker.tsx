import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react"
import { ArrowRight, Database, Globe, Laptop, LoaderCircle, RotateCw, Search, Server, Sheet, Smartphone, Terminal, X } from "lucide-react"
import { openPairing } from "@/lib/deep-link-runtime"
import { mobileSession } from "@/lib/mobile-session"
import { connectTo, lastDesktopConnection, removeDesktopShortcut, savedServers, stopDesktopResume } from "@/lib/native-connection"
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
  const [failedResume, setFailedResume] = useState<{ origin: string; managed: boolean } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState("")
  const serverInput = useRef<HTMLInputElement>(null)
  const recentList = useRef<HTMLDivElement>(null)
  const findButton = useRef<HTMLButtonElement>(null)
  const cloud = import.meta.env.VITE_OPENGTM_CLOUD_URL
  const engine = window.openGTMDesktop
  const mobile = mobileSession()
  const saved = engine?.localEngine ? history.filter(origin => origin !== "http://127.0.0.1:43123") : history
  const canExpand = !!engine && saved.length > 3
  const query = filter.trim().toLowerCase()
  const visible = canExpand && !expanded ? saved.slice(0, 3) :
    canExpand && query ? saved.filter(origin => origin.toLowerCase().includes(query)) : saved
  useEffect(() => {
    const refresh = () => setHistory(savedServers())
    window.addEventListener("storage", refresh)
    return () => window.removeEventListener("storage", refresh)
  }, [])

  function updateShortcut(origin: string, action: "remove" | "stop") {
    try {
      if (action === "stop") stopDesktopResume(origin)
      else {
        removeDesktopShortcut(origin)
        setHistory(savedServers())
        if (origin === address) setAddress("")
      }
      if (failedResume?.origin === origin || origin === address) {
        setFailedResume(null)
        setError("")
      }
      serverInput.current?.focus()
    } catch {
      setError("Could not update recent connections. Check your app storage and try again.")
    }
  }

  const open = useCallback(async (value: string, local = false, resume = false) => {
    setBusy(local ? "Starting the local engine…" : "Connecting…")
    setFailedResume(null)
    if (!local) setAddress(value)
    setError("")
    try { await connectTo(local && engine ? await engine.startEngine() : value, local) }
    catch (reason) {
      if (resume) setFailedResume({ origin: value, managed: local })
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

  function toggleRecents() {
    setFilter("")
    setExpanded(!expanded)
    if (expanded) findButton.current?.focus()
  }

  function navigateRecents(event: KeyboardEvent) {
    if (!engine || busy || event.nativeEvent.isComposing) return
    if (event.key === "Escape" && expanded && canExpand) {
      event.preventDefault()
      toggleRecents()
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const rows = recentList.current?.querySelectorAll<HTMLButtonElement>(".gtm-connect-row")
    if (!rows?.length) return
    const index = Array.prototype.indexOf.call(rows, event.target)
    if (index < 0 && event.key === "ArrowUp") return
    event.preventDefault()
    const next = index + (event.key === "ArrowDown" ? 1 : -1)
    if (next < 0) (recentList.current?.querySelector("input") ?? serverInput.current)?.focus()
    else rows[next]?.focus()
  }
  if (installing) return <ServerInstaller back={() => setInstalling(false)} />
  return <main className="gtm-connections gtm-glass-backdrop launcher-layout">
    <LauncherBrand refreshStars={!engine} />
    <GlassSurface className="gtm-connect-panel launcher-workspace">
      <h1>Open a workspace</h1>
      {(engine || cloud || mobile) && <div className="launcher-destinations">
        {engine?.localEngine && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open("", true)}>
          <Laptop /><span><strong>This computer</strong>
            {engine.windows && <small>Run locally with WSL 2</small>}</span><ArrowRight /></button>}
        {engine && <button type="button" className="gtm-connect-row" onClick={() => void engine.openListCleaner()}
          aria-labelledby="clean-csv-title" aria-describedby="clean-csv-detail">
          <Sheet /><span><strong id="clean-csv-title">Clean CSV</strong><small id="clean-csv-detail">Offline · No upload</small></span><ArrowRight /></button>}
        {cloud && <button disabled={!!busy} className="gtm-connect-row" onClick={() => void open(cloud)}>
          <Globe /><span><strong>OpenGTM Cloud</strong><small>{cloud}</small></span><ArrowRight /></button>}
        {mobile && <button type="button" disabled={!!busy} className="gtm-connect-row" onClick={() => openPairing()}>
          <Smartphone /><span><strong>Pair with a computer</strong><small>Use a code instead of your password</small></span><ArrowRight /></button>}
      </div>}
      <form onSubmit={submit}>
        <label htmlFor="gtm-server"><Server size={16} /> Connect to a server</label>
        <div><input required ref={serverInput} id="gtm-server" type="url" inputMode="url" placeholder="https://gtm.example.com" readOnly={!!busy}
          autoFocus={!!engine} onKeyDown={navigateRecents} autoCapitalize="none" spellCheck={false} value={address}
          onChange={e => { setAddress(e.target.value); setError(""); setFailedResume(null) }} />
        <button type="submit" disabled={!!busy}>Connect</button></div>
      </form>
      {busy && <p role="status"><LoaderCircle className="animate-spin" size={16} />{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {error && failedResume && <div className="launcher-recovery">
        <button className="launcher-install" onClick={() => void open(failedResume.origin, failedResume.managed, true)}>
          <RotateCw size={16} />Retry</button>
        <button className="launcher-install" onClick={() => updateShortcut(failedResume.origin, "stop")}>Stop reopening on launch</button>
      </div>}
      {engine?.installServer && <button disabled={!!busy} className="launcher-install" onClick={() => { setError(""); setInstalling(true) }}>
        <Terminal size={16} />Install on a server via SSH</button>}
      {saved.length > 0 && <section>
        <div className="launcher-recent-header">
          <h2>Recent connections</h2>
          {canExpand && <button className="launcher-install" ref={findButton} aria-expanded={expanded}
            aria-controls="gtm-recents" onClick={toggleRecents}>
            {expanded ? "Show less" : <><Search size={16} />Find all ({saved.length})</>}
          </button>}
        </div>
        <div id="gtm-recents" ref={recentList} onKeyDown={navigateRecents}>
          {canExpand && expanded && <input type="search" autoFocus aria-label="Find a recent connection"
            placeholder="Find a server" value={filter} onChange={event => setFilter(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && visible.length && !busy) void open(visible[0])
            }} />}
          {!visible.length && <p role="status">No matching servers</p>}
          <div className={canExpand && expanded ? "launcher-recent-scroll" : undefined}>
            {visible.map(origin => <div className="launcher-recent" key={origin}>
              <button className="gtm-connect-row" disabled={!!busy} onClick={() => void open(origin)}>
                <Database size={18} /><span>{origin}</span><ArrowRight size={16} /></button>
              {engine && <button className="launcher-remove" disabled={!!busy} onClick={() => updateShortcut(origin, "remove")}
                aria-label={`Remove ${new URL(origin).host} from recent connections`}
                title="Remove from recent connections without signing out">
                <X size={16} aria-hidden="true" />
              </button>}
            </div>)}
          </div>
        </div>
      </section>}
    </GlassSurface>
    <LauncherCommunity />
  </main>
}
