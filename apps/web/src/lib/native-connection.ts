import { ACTIVE_CONNECTION as ACTIVE, mobileSession } from "./mobile-session"

export const nativeClient = import.meta.env.VITE_OPENGTM_NATIVE === "true"
const MANAGED = "opengtm.managed-engine"
const SAVED = "opengtm.servers"
const LAST_DESKTOP = "opengtm.last-connection"

export type ServerInstall = {
  host: string; port: number; username: string; origin: string
  auth: "password" | "key"; secret: string; tls: "caddy" | "existing"
}
export type ServerInstalled = {origin: string; token?: string}

declare global {
  interface Window {
    openGTMDesktop?: {
      mac: boolean
      windows: boolean
      agentCliPath?: string
      localEngine: boolean
      installServer(options: ServerInstall): Promise<ServerInstalled>
      onQuickChat?(callback: () => void): () => void
      onInstallProgress(callback: (phase: string) => void): () => void
      protectSession(server: string, token: string): string | null
      restoreSession(server: string, ciphertext: string): string | null
      startEngine(): Promise<string>
      setupLocalAdmin(account: { username: string; password: string; workspace_name?: string }): Promise<{ status: number; body: unknown }>
      openWorkspaceMenu(): Promise<void>
      openListCleaner(): Promise<void>
      setCaptionTheme(dark: boolean): Promise<void>
    }
  }
}

export function serverOrigin(input: string): string {
  const url = new URL(input.trim())
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (!(url.protocol === "https:" || (loopback && url.protocol === "http:"))) {
    throw new Error("Enter an HTTPS server address. HTTP is supported on localhost.")
  }
  if (url.username || url.password) throw new Error("Remove the username and password. Sign in after connecting.")
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(`Enter just the server address, ${url.origin}`)
  return url.origin
}

function storedConnection(): string | null {
  if (!nativeClient) return null
  try {
    const saved = sessionStorage.getItem(ACTIVE)
    return saved ? serverOrigin(saved) : null
  } catch { return null }
}

// A window keeps the same destination for its entire lifetime, including retries.
export const connection = storedConnection()
export const managedLocal = nativeClient && window.openGTMDesktop?.localEngine === true &&
  connection === "http://127.0.0.1:43123" && sessionStorage.getItem(MANAGED) === connection
export const profileKey = (key: string) => connection ? `${key}:${connection}` : key
export function backendUrl(path: string) {
  if (!connection) return path
  const url = new URL(path, connection)
  if (url.origin !== connection) throw new Error("Connection origin mismatch")
  return url.href
}

export function lastDesktopConnection(): { origin: string; managed: boolean } | null {
  if (!window.openGTMDesktop) return null
  try {
    const last = JSON.parse(localStorage.getItem(LAST_DESKTOP) ?? "null")
    if (!last) return null
    const origin = serverOrigin(last.origin)
    return { origin, managed: last.managed === true && origin === "http://127.0.0.1:43123" }
  } catch { return null }
}

export function savedServers(): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(SAVED) ?? "[]")
    return Array.isArray(values) ? values.filter((v): v is string => {
      // One damaged entry should not hide the rest of the history.
      try { return typeof v === "string" && serverOrigin(v) === v }
      catch { return false }
    }) : []
  } catch { return [] }
}

export function stopDesktopResume(origin: string) {
  if (lastDesktopConnection()?.origin === origin) localStorage.removeItem(LAST_DESKTOP)
}

/** Remove a launcher shortcut without changing active windows or stored sessions. */
export function removeDesktopShortcut(origin: string) {
  if (!window.openGTMDesktop) return
  stopDesktopResume(origin)
  localStorage.setItem(SAVED, JSON.stringify(savedServers().filter(server => server !== origin)))
}

export async function connectTo(input: string, managed = false) {
  const origin = serverOrigin(input)
  const response = await fetch(origin + "/auth/setup/status", {
    signal: AbortSignal.timeout(10000), redirect: "error", credentials: "omit", cache: "no-store"
  })
  if (!response.ok) throw new Error(`Server returned HTTP ${response.status}.`)
  const status = await response.json().catch(error => {
    if (error instanceof SyntaxError) return null
    throw error
  })
  if (typeof status?.setup_required !== "boolean") throw new Error("This server did not return an OpenGTM setup status. Check the workspace address.")
  localStorage.setItem(SAVED, JSON.stringify([origin, ...savedServers().filter(v => v !== origin)].slice(0, 20)))
  if (window.openGTMDesktop) localStorage.setItem(LAST_DESKTOP, JSON.stringify({ origin, managed }))
  // A phone reopens this server after the OS ends the app (see reopenConnection).
  await mobileSession()?.rememberConnection(origin)
  sessionStorage.setItem(ACTIVE, origin)
  if (managed) sessionStorage.setItem(MANAGED, origin)
  else sessionStorage.removeItem(MANAGED)
  window.location.replace("/")
}

/**
 * Reopen the server a phone was connected to when its webview was last alive.
 * The desktop equivalent is `?resume`, which probes the server and may start
 * the local engine first; a phone reopens its server without waiting on the network.
 * Returns true when the page is reloading into that connection.
 */
export function reopenConnection(remembered: string): boolean {
  if (connection) return false
  try {
    sessionStorage.setItem(ACTIVE, serverOrigin(remembered))
  } catch { return false }
  window.location.replace(window.location.href)
  return true
}

export function showConnections() {
  const mobile = mobileSession()
  if (!mobile) return window.location.assign("/connections")
  // Leaving a server on a phone signs this device out of it, notifications included.
  void import("./push-runtime").then(push => push.pushSignOut()).catch(() => {}).then(() => mobile.forget()).finally(() => {
    sessionStorage.removeItem(ACTIVE)
    window.location.assign("/connections")
  })
}
