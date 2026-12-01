// Auth token + active-workspace persistence and a global fetch interceptor.
//
// The backend (see core/tenancy.py) now requires `Authorization: Bearer <jwt>`
// on every business endpoint and an `X-Workspace-Id` header to pick a workspace.
// Rather than editing ~60 scattered fetch() call sites, we wrap window.fetch once
// so every same-origin /api request (and /auth/me) carries the right headers and
// 401s funnel through a single logout handler.

import { randomId } from "./insecure-context"
import { rememberNextStep } from "@/lib/notify"
import { backendUrl, connection, profileKey, reopenConnection, showConnections } from "./native-connection"
import { mobileSession, startMobileSession, type SessionVault, type StoredSession } from "./mobile-session"
import { sessionEnded, type SessionEndReason } from "./session-end"

export const TOKEN_KEY = profileKey("yupcha_token")
const WS_KEY = profileKey("yupcha_workspace_id")
const desktop = connection ? window.openGTMDesktop : undefined
type DesktopSession = StoredSession
let cachedSession: { stored: string; session: DesktopSession | null } | undefined
// Each tab keeps the workspace it actually displays. localStorage remembers the
// preference for new tabs; another tab must not redirect this tab's API headers.
let tabWorkspace: string | null | undefined

let unauthorizedHandler: (() => void) | null = null

function decryptSession(stored: string): DesktopSession | null {
  if (!desktop || !connection) return null
  const raw = desktop.restoreSession(connection, stored)
  if (!raw) return null
  try {
    const session = JSON.parse(raw)
    return typeof session.token === "string" && typeof session.loginId === "string" ? session : null
  } catch { return null }
}

export function sameDesktopLogin(before: string | null, after: string | null): boolean {
  if (!desktop || !before || !after) return false
  const old = decryptSession(before)
  return !!old && old.loginId === decryptSession(after)?.loginId
}

function saveDesktopSession(session: DesktopSession) {
  const raw = JSON.stringify(session)
  const stored = desktop!.protectSession(connection!, raw)
  if (stored) {
    localStorage.setItem(TOKEN_KEY, stored)
    sessionStorage.removeItem(TOKEN_KEY)
  } else {
    // A desktop without an OS keyring keeps the session for this window.
    sessionStorage.setItem(TOKEN_KEY, raw)
    localStorage.removeItem(TOKEN_KEY)
  }
  cachedSession = { stored: stored ?? raw, session }
}

function readDesktopSession(): DesktopSession | null {
  const temporary = sessionStorage.getItem(TOKEN_KEY)
  const stored = temporary ?? localStorage.getItem(TOKEN_KEY)
  if (!stored) return null
  if (cachedSession?.stored === stored) return cachedSession.session
  if (temporary) {
    // Earlier desktop builds kept the access token directly in sessionStorage.
    let session: DesktopSession
    try { session = JSON.parse(temporary) } catch { session = { token: temporary, loginId: randomId() } }
    if (!session || typeof session.token !== "string") return null
    saveDesktopSession(session)
    return session
  }
  const session = decryptSession(stored)
  cachedSession = { stored, session }
  return session
}

const desktopVault: SessionVault = {
  read: readDesktopSession,
  write: saveDesktopSession,
  clear() {
    cachedSession = undefined
    localStorage.removeItem(TOKEN_KEY)
    sessionStorage.removeItem(TOKEN_KEY)
  }
}

// A native shell keeps the session, refresh token included, in the OS credential
// store: the desktop keyring, or the mobile Keychain / Keystore once main.tsx has
// loaded it. A browser tab, and a shell without either, keeps the access token only.
function vault(): SessionVault | undefined {
  if (!connection) return undefined
  return desktop ? desktopVault : mobileSession()
}

/**
 * Load the mobile session before the first render. Resolves true when the page
 * is reloading into the server this device was last connected to.
 */
export async function restoreNativeSession(): Promise<boolean> {
  const remembered = await startMobileSession(connection, TOKEN_KEY)
  return remembered !== null && reopenConnection(remembered)
}

/** Whether this window is signed in to `server` right now. */
export function signedInTo(server: string): boolean {
  return connection === server && getToken() !== null
}

/**
 * Keep the session a phone was given by pairing with `server`, so that opening
 * that server finds it signed in. A session this phone still held for that
 * server is replaced, and the server is asked to end it. Rejects when the
 * session cannot be stored.
 */
export async function keepPairedSession(server: string, tokens: { access_token: string; refresh_token: string }): Promise<void> {
  const mobile = mobileSession()
  if (!mobile) throw new Error("This device cannot store a session.")
  const key = `yupcha_token:${server}`
  const previous = await mobile.readFor(key)
  try {
    await mobile.storeFor(key, { token: tokens.access_token, refresh: tokens.refresh_token, loginId: randomId() })
  } catch (reason) {
    // A session this phone cannot keep is not left signed in on the server.
    await revoke(server, tokens.access_token, tokens.refresh_token)
    throw reason
  }
  // The account may differ: an offline start must not open the one remembered from before.
  localStorage.removeItem(`opengtm.offline-identity:${server}`)
  if (previous) await revoke(server, previous.token, previous.refresh)
}

export function getToken(): string | null {
  const kept = vault()
  if (kept) return kept.read()?.token ?? null
  return (connection ? sessionStorage : localStorage).getItem(TOKEN_KEY)
}

export function setToken(token: string, refresh?: string): void {
  const kept = vault()
  if (kept) kept.write({ token, refresh, loginId: randomId() })
  else (connection ? sessionStorage : localStorage).setItem(TOKEN_KEY, token)
}

/** When a JWT expires (epoch ms), or null when it cannot be read. */
function expiry(token: string): number | null {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")
    const exp = JSON.parse(atob(payload)).exp
    return typeof exp === "number" ? exp * 1000 : null
  } catch { return null }
}

function needsRenewal(token: string): boolean {
  const expires = expiry(token)
  return expires !== null && expires <= Date.now() + 30_000
}

/**
 * Whether the stored session has ended by its own dates: the refresh token,
 * or the access token when there is none, is past its expiry. The server need
 * not be asked, so a device without a connection can stop showing kept data.
 */
export function sessionLapsed(): boolean {
  const session = vault()?.read()
  const last = session?.refresh ?? session?.token ?? getToken()
  const expires = last ? expiry(last) : null
  return expires !== null && expires <= Date.now()
}

let pendingRenewal: { token: string; promise: Promise<string> } | undefined
async function renewSession(kept: SessionVault, current: StoredSession): Promise<string> {
  if (pendingRenewal?.token === current.token) return pendingRenewal.promise
  const renew = async () => {
    const response = await fetch("/auth/refresh", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: current.refresh })
    })
    const data = response.ok ? await response.json() : null
    const latest = kept.read()
    if (latest?.loginId !== current.loginId) throw new Error("Sign-in changed.")
    if (latest.token !== current.token) return latest.token
    if (!data || typeof data.access_token !== "string") {
      if (response.status === 401) refused()
      throw new Error("Could not renew the session.")
    }
    kept.write({ ...current, token: data.access_token, refresh: data.refresh_token ?? current.refresh })
    return data.access_token as string
  }
  const promise = renew()
  pendingRenewal = { token: current.token, promise }
  try { return await promise } finally {
    if (pendingRenewal?.promise === promise) pendingRenewal = undefined
  }
}

/**
 * Renew an access token that has expired or is about to, as when a phone wakes
 * after the token's lifetime. A no-op in the browser, which holds no refresh token.
 */
export async function renewSessionIfNeeded(): Promise<void> {
  const kept = vault()
  const current = kept?.read()
  if (kept && current?.refresh && needsRenewal(current.token)) await renewSession(kept, current)
}

export function clearToken(): void {
  const kept = vault()
  if (kept) kept.clear()
  else (connection ? sessionStorage : localStorage).removeItem(TOKEN_KEY)
}

// The server no longer accepts this device's session: it was revoked from
// another device, it expired, or the account was disabled. The stored tokens
// are removed first, then everything else kept for the user (lib/session-end),
// and the app shows the sign-in page.
function refused(): void {
  clearToken()
  void sessionEnded({ reason: "revoked", connection })
  unauthorizedHandler?.()
}

const SIGN_OUT_TIMEOUT_MS = 4000

/** Ask the server at `origin` to end a session. Best effort: one that cannot be told expires on its own. */
async function revoke(origin: string, token: string, refresh?: string): Promise<void> {
  try {
    await fetch(`${origin}/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(refresh ? { refresh_token: refresh } : {}),
      redirect: "error", credentials: "omit", keepalive: true,
      signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS)
    })
  } catch {
    // Offline or unreachable.
  }
}

/**
 * Sign this device out: ask the server to revoke its session, then remove the
 * stored tokens and whatever else is kept for the user on this device. The
 * local part always happens; a server that cannot be reached still loses the
 * session when its refresh token expires.
 */
export async function signOut(reason: Exclude<SessionEndReason, "revoked"> = "signed-out"): Promise<void> {
  // While the session still works: this phone stops receiving for the account.
  await import("./push-runtime").then(push => push.pushSignOut()).catch(() => {})
  const token = getToken()
  const refresh = vault()?.read()?.refresh
  // Removed before the request: nothing may use the session while it is being revoked.
  clearToken()
  if (token) {
    try {
      await fetch("/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(refresh ? { refresh_token: refresh } : {}),
        keepalive: true,
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS)
      })
    } catch {
      // Offline or unreachable: this device is signed out all the same.
    }
  }
  await sessionEnded({ reason, connection })
}

/** "Switch server". On a phone, leaving a server signs this device out of it first. */
export async function leaveServer(): Promise<void> {
  if (mobileSession()) await signOut("switched-server")
  showConnections()
}

export function getActiveWorkspace(): string | null {
  if (tabWorkspace === undefined) tabWorkspace = localStorage.getItem(WS_KEY)
  return tabWorkspace
}

export function setActiveWorkspace(id: string | null): void {
  tabWorkspace = id
  if (id) localStorage.setItem(WS_KEY, id)
  else localStorage.removeItem(WS_KEY)
}

/** Register the callback fired when any authed request returns 401. */
export function onUnauthorized(fn: () => void): void {
  unauthorizedHandler = fn
}

/** Build the query suffix used to authenticate EventSource / WebSocket
 *  connections, which cannot send an Authorization header. */
export function authQuery(): string {
  const params = new URLSearchParams()
  const token = getToken()
  if (token) params.set("token", token)
  const ws = getActiveWorkspace()
  if (ws) params.set("workspace_id", ws)
  const s = params.toString()
  return s ? `?${s}` : ""
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  return input.url
}

/** A request that should carry our auth headers: our own API, plus /auth/me, the devices list and pairing. */
function needsAuth(url: string): boolean {
  return url.startsWith("/api/") || url.startsWith("/auth/me") || url.startsWith("/auth/sessions") ||
    url.startsWith("/auth/pairing")
}

/** Remembers where the server says an error is fixed, for the error toast. */
async function noteNextStep(res: Response): Promise<void> {
  try {
    const body = (await res.clone().json()) as { detail?: unknown }
    if (typeof body?.detail === "string") {
      rememberNextStep(body.detail, res.headers.get("X-Next-Step"), res.headers.get("X-Next-Step-Label"))
    }
  } catch {
    // not JSON: nothing to remember
  }
}

let installed = false

/** Wrap window.fetch exactly once. Idempotent. Call before the app renders. */
export function installFetchInterceptor(): void {
  if (installed) return
  installed = true
  const orig = window.fetch.bind(window)

  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const raw = urlOf(input)
    const parsed = new URL(raw, window.location.href)
    const route = parsed.pathname + parsed.search
    const routed = connection && parsed.origin === window.location.origin &&
      /^\/(api|auth|scim|admin)(\/|$)/.test(parsed.pathname)
    const dest = routed ? backendUrl(route) : raw
    const request = routed && input instanceof Request ? new Request(dest, input) : routed ? dest : input
    if (routed) init = { ...init, redirect: "error", credentials: "omit" }
    if (parsed.origin !== window.location.origin || !needsAuth(route)) return orig(request, init)

    const headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    let token = getToken()
    const kept = token ? vault() : undefined
    if (token && kept && needsRenewal(token)) {
      const current = kept.read()
      if (current?.refresh && (!headers.has("Authorization") || headers.get("Authorization") === `Bearer ${token}`)) {
        token = await renewSession(kept, current)
        headers.set("Authorization", `Bearer ${token}`)
      }
    }
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`)
    }
    const ws = getActiveWorkspace()
    if (ws && !headers.has("X-Workspace-Id")) {
      headers.set("X-Workspace-Id", ws)
    }

    const res = await orig(request, { ...init, headers })
    if (res.status === 401 && token && headers.get("Authorization") === `Bearer ${token}` && token === getToken()) {
      refused()
    }
    // Awaited so the destination is known before the caller shows its toast.
    if (!res.ok && res.headers.get("X-Next-Step")) await noteNextStep(res)
    return res
  }
}
