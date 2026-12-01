import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { defaultFor, fixtureFor } from "../a11y/fixtures/routes"

/**
 * A stand-in OpenGTM server on its own origin, speaking real HTTP: the browser
 * makes real cross-origin requests to it, with CORS preflights and Bearer tokens.
 * It implements the auth contract of apps/backend-go (/auth/token, /auth/refresh,
 * /auth/logout, access tokens that expire, and device sessions: every sign-in is
 * a session whose tokens stop working when it is revoked, see
 * docs/go-port/runbooks/device-sessions.md), pairs a phone with a signed-in
 * session (docs/go-port/runbooks/device-pairing.md) and answers /api/** from
 * the a11y fixtures. It is not the Go API: use e2e/real for that.
 */

export const USER = { username: "admin", password: "correct-horse-battery" }
const ACCESS_TTL_MS = 30 * 60_000 // ACCESS_TOKEN_EXPIRE_MINUTES default

export interface Seen { method: string; path: string; origin: string | null; authorization: string | null; status: number }

export interface DeviceSession {
  id: string; device_label: string; platform: string; auth_method: string; workspace_id: null
  created_at: string; last_used_at: string; expires_at: string
  /** Generation of the newest refresh token. */
  gen: number
  revoked: boolean
}
const REFRESH_TTL_MS = 14 * 24 * 3600_000
const PAIRING_TTL_MS = 5 * 60_000
const CODE_SYMBOLS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const randomCode = () => Array.from(randomBytes(12), byte => CODE_SYMBOLS[byte & 31]).join("")

/** A pairing challenge (apps/backend-go/internal/api/authpairing.go). */
interface PairingRow {
  id: string; code: string; owner: string; expires: number
  status: "pending" | "claimed" | "approved" | "used" | "denied" | "cancelled"
  device_label: string; platform: string; claim: string; verification: string
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

/**
 * `refreshTtlMs` makes refresh tokens JWTs that expire, as the Go API's are
 * (REFRESH_TOKEN_EXPIRE_MINUTES); without it they are opaque and never expire.
 * `pushPlatforms`: what the server has push credentials for. None by default, like a fresh install.
 */
export async function startBackend(accessTtlMs = ACCESS_TTL_MS, refreshTtlMs?: number, pushPlatforms: string[] = []) {
  let ahead = 0
  const now = () => Date.now() + ahead
  let serial = 0
  const access = new Map<string, { expires: number; sid: string }>()
  const sessions = new Map<string, DeviceSession>()
  /** Refresh tokens that expire, mapped to the session generation they stand for. */
  const expiring = new Map<string, { opaque: string; lapses: number }>()
  /** GET answers that replace the a11y fixtures, by path. */
  const answers = new Map<string, unknown>()
  const seen: Seen[] = []
  const streams = new Set<ServerResponse>()
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z")
  // Keeps the tokens of two stand-in servers apart.
  const issuer = Math.random().toString(36).slice(2)
  const devices = new Map<string, Record<string, unknown>>() // push token -> registration

  const pairings: PairingRow[] = []

  const signIn = (label: string, platform: string, method = "pwd"): DeviceSession => {
    const id = `session-${++serial}`
    const session: DeviceSession = {
      id, device_label: label, platform: ["web", "desktop", "ios", "android"].includes(platform) ? platform : "unknown",
      auth_method: method, workspace_id: null, created_at: iso(now()), last_used_at: iso(now()),
      expires_at: iso(now() + REFRESH_TTL_MS), gen: 1, revoked: false
    }
    sessions.set(id, session)
    return session
  }

  /** The access token of `session` and the refresh token of its newest generation. */
  const mint = (session: DeviceSession) => {
    const expires = now() + accessTtlMs
    const token = `${part({ alg: "none" })}.${part({ iss: issuer, sub: USER.username, exp: Math.floor(expires / 1000), sid: session.id, n: ++serial })}.e2e`
    access.set(token, { expires, sid: session.id })
    const opaque = `refresh-${session.id}-${session.gen}`
    if (refreshTtlMs === undefined) return { access_token: token, refresh_token: opaque, token_type: "bearer" }
    const lapses = now() + refreshTtlMs
    const renewal = `${part({ alg: "none" })}.${part({ sub: USER.username, type: "refresh", exp: Math.floor(lapses / 1000), n: ++serial })}.e2e`
    expiring.set(renewal, { opaque, lapses })
    return { access_token: token, refresh_token: renewal, token_type: "bearer" }
  }

  /** The session and generation a refresh token names; null when it is unknown or has expired. */
  const parseRefresh = (token: unknown): { sid: string; gen: number } | null => {
    if (typeof token !== "string") return null
    const issued = expiring.get(token)
    if (issued && issued.lapses <= now()) return null
    const match = /^refresh-(session-\d+)-(\d+)$/.exec(issued?.opaque ?? token)
    return match ? { sid: match[1], gen: Number(match[2]) } : null
  }

  /** The live session a refresh token belongs to; a replaced generation coming back revokes it. */
  const renew = (token: unknown): DeviceSession | null => {
    const named = parseRefresh(token)
    const session = named ? sessions.get(named.sid) : undefined
    if (!named || !session || session.revoked) return null
    if (named.gen === session.gen) session.gen++
    else if (named.gen !== session.gen - 1) { session.revoked = true; return null }
    session.last_used_at = iso(now())
    session.expires_at = iso(now() + REFRESH_TTL_MS)
    return session
  }

  const live = (bearer: string): DeviceSession | null => {
    const issued = access.get(bearer)
    const session = issued && issued.expires > now() ? sessions.get(issued.sid) : undefined
    return session && !session.revoked ? session : null
  }

  const pairingOut = (row: PairingRow) => {
    const open = row.status === "pending" || row.status === "claimed" || row.status === "approved"
    const status = open && row.expires <= now() ? "expired" : row.status
    return {
      id: row.id, status, device_label: row.device_label, platform: row.platform,
      verification_code: status === "claimed" || status === "approved" ? row.verification : null,
      expires_at: iso(row.expires), poll_interval: 2
    }
  }

  /** The phone's two calls, which carry no identity. */
  const pairingPhone = (path: string, input: Record<string, unknown>): [number, unknown] => {
    if (path === "/auth/pairing/claim") {
      const typed = String(input.code ?? "").toUpperCase().replace(/[\s-]/g, "")
      const row = pairings.find(item => item.code === typed)
      if (!row) return [404, { detail: "Pairing code is not valid" }]
      if (row.status === "cancelled" || (row.status === "pending" && row.expires <= now())) return [410, { detail: "Pairing code has expired" }]
      if (row.status !== "pending") return [409, { detail: "Pairing code was already used" }]
      Object.assign(row, {
        status: "claimed", claim: `claim-${issuer}-${++serial}`, verification: String(100_000 + (serial * 7919) % 900_000),
        device_label: String(input.device_label ?? ""), platform: String(input.device_platform ?? "unknown"), expires: now() + PAIRING_TTL_MS
      })
      return [200, { claim_token: row.claim, verification_code: row.verification, expires_at: iso(row.expires), poll_interval: 2 }]
    }
    const row = pairings.find(item => item.claim !== "" && item.claim === input.claim_token)
    if (!row) return [404, { detail: "Pairing code is not valid" }]
    if (row.status === "used") return [409, { detail: "Pairing code was already used" }]
    if (row.status === "denied" || row.status === "cancelled") return [403, { detail: "Pairing was denied" }]
    if (row.expires <= now()) return [410, { detail: "Pairing code has expired" }]
    if (row.status !== "approved") return [202, { status: "pending", poll_interval: 2 }]
    // Approval counts only while the approving session is still signed in.
    if (sessions.get(row.owner)?.revoked !== false) {
      row.status = "denied"
      return [403, { detail: "Pairing was denied" }]
    }
    row.status = "used"
    return [200, mint(signIn(row.device_label, row.platform, "pairing"))]
  }

  /** The routes of the signed-in session that shows a code. Another session's challenge does not exist. */
  const pairingOwner = (method: string, path: string, current: DeviceSession): [number, unknown] => {
    if (path === "/auth/pairing" && method === "POST") {
      for (const row of pairings) {
        if (row.owner === current.id && ["pending", "claimed", "approved"].includes(row.status)) row.status = "cancelled"
      }
      const row: PairingRow = {
        id: `pairing-${++serial}`, code: randomCode(), owner: current.id, expires: now() + PAIRING_TTL_MS,
        status: "pending", device_label: "", platform: "unknown", claim: "", verification: ""
      }
      pairings.push(row)
      return [201, { ...pairingOut(row), code: row.code }]
    }
    const [, id, action] = /^\/auth\/pairing\/([^/]+)(?:\/(approve|deny))?$/.exec(path) ?? []
    const row = pairings.find(item => item.id === id && item.owner === current.id)
    if (!row) return [404, { detail: "Pairing not found" }]
    if (!action) return [200, pairingOut(row)]
    const { status } = pairingOut(row)
    if (status === "expired") return [410, { detail: "Pairing has expired" }]
    if (action === "approve" ? status !== "claimed" : !["pending", "claimed", "approved"].includes(status)) {
      return [409, { detail: `Pairing cannot be ${action === "approve" ? "approved" : "denied"} now` }]
    }
    row.status = action === "approve" ? "approved" : "denied"
    return [200, pairingOut(row)]
  }

  const body = (req: IncomingMessage) => new Promise<string>(resolve => {
    let text = ""
    req.on("data", chunk => { text += chunk })
    req.on("end", () => resolve(text))
  })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://backend")
    const path = url.pathname
    const origin = req.headers.origin ?? null
    const authorization = req.headers.authorization ?? null
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin)
      res.setHeader("Vary", "Origin")
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
        "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] ?? "",
        "Access-Control-Max-Age": "600"
      })
      return void res.end()
    }
    const send = (status: number, payload: unknown) => {
      seen.push({ method: req.method ?? "", path, origin, authorization, status })
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      res.end(JSON.stringify(payload))
    }
    const text = req.method === "GET" ? "" : await body(req)

    if (path === "/auth/setup/status") return send(200, { setup_required: false, token_required: false })
    if (path === "/auth/token" && req.method === "POST") {
      const form = new URLSearchParams(text)
      return form.get("username") === USER.username && form.get("password") === USER.password
        ? send(200, mint(signIn(form.get("device_label") ?? "", form.get("device_platform") ?? "")))
        : send(401, { detail: "Incorrect username or password" })
    }
    if (path === "/auth/refresh" && req.method === "POST") {
      let token: unknown
      try { token = JSON.parse(text).refresh_token } catch { /* 401 below */ }
      const session = renew(token)
      return session ? send(200, mint(session)) : send(401, { detail: "Invalid refresh token" })
    }
    if (path === "/auth/logout" && req.method === "POST") {
      let token: unknown
      try { token = JSON.parse(text).refresh_token } catch { /* the bearer may still name the session */ }
      for (const id of [parseRefresh(token)?.sid, access.get(authorization?.replace(/^Bearer /, "") ?? "")?.sid]) {
        const session = id ? sessions.get(id) : undefined
        if (session) session.revoked = true
      }
      seen.push({ method: "POST", path, origin, authorization, status: 204 })
      res.writeHead(204, { "Cache-Control": "no-store" })
      return void res.end()
    }

    if ((path === "/auth/pairing/claim" || path === "/auth/pairing/redeem") && req.method === "POST") {
      let input: Record<string, unknown> = {}
      try { input = JSON.parse(text) } catch { /* answered as an unknown code */ }
      return send(...pairingPhone(path, input))
    }

    // EventSource cannot send headers: a single-use ticket authenticates the stream.
    if (path === "/api/events" && req.method === "GET") {
      seen.push({ method: "GET", path, origin, authorization, status: url.searchParams.has("ticket") ? 200 : 401 })
      if (!url.searchParams.has("ticket")) { res.writeHead(401); return void res.end() }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
      res.write(`data: ${JSON.stringify({ type: "heartbeat" })}\n\n`)
      streams.add(res)
      req.on("close", () => streams.delete(res))
      return
    }

    const current = live(authorization?.replace(/^Bearer /, "") ?? "")
    if (!current) return send(401, { detail: "Could not validate credentials" })
    if (path === "/auth/sessions" && req.method === "GET") {
      const usable = [...sessions.values()].filter(session => !session.revoked)
      return send(200, { sessions: [current, ...usable.filter(session => session !== current)]
        .map(({ gen: _gen, revoked: _revoked, ...session }) => ({ ...session, current: session.id === current.id })) })
    }
    if (path === "/auth/sessions/revoke-others" && req.method === "POST") {
      const others = [...sessions.values()].filter(session => !session.revoked && session !== current)
      for (const session of others) session.revoked = true
      return send(200, { revoked: others.length })
    }
    if (path.startsWith("/auth/sessions/") && req.method === "DELETE") {
      const session = sessions.get(decodeURIComponent(path.slice("/auth/sessions/".length)))
      if (!session || session.revoked) return send(404, { detail: "Session not found" })
      session.revoked = true
      seen.push({ method: "DELETE", path, origin, authorization, status: 204 })
      res.writeHead(204)
      return void res.end()
    }
    if (path === "/auth/pairing" || path.startsWith("/auth/pairing/")) return send(...pairingOwner(req.method ?? "", path, current))
    if (path === "/api/events/ticket") return send(200, { ticket: `ticket-${++serial}` })
    // The push contract of apps/backend-go (internal/api/pushroutes.go).
    if (path === "/api/push/config") {
      return send(200, { enabled: pushPlatforms.length > 0, platforms: pushPlatforms, events: ["run.completed", "run.failed", "draft.review"] })
    }
    if (path === "/api/push/devices" && req.method === "PUT") {
      const registration = JSON.parse(text) as Record<string, unknown>
      if (!pushPlatforms.includes(String(registration.platform))) return send(409, { detail: "Push notifications are not configured on this server." })
      devices.set(String(registration.token), registration)
      return send(200, { id: `device-${devices.size}`, platform: registration.platform, events: registration.events, show_details: registration.show_details })
    }
    if (path === "/api/push/devices/unregister" && req.method === "POST") {
      return send(200, { ok: true, removed: devices.delete(String(JSON.parse(text).token)) ? 1 : 0 })
    }
    const fixture = req.method === "GET" ? answers.get(path) ?? fixtureFor(path) : undefined
    send(200, fixture ?? defaultFor(path))
  })

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  async function asOwner<T>(token: string, method: string, path: string): Promise<T> {
    const response = await fetch(origin + path, { method, headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`)
    return await response.json() as T
  }

  return {
    origin,
    seen,
    answers,
    /** Requests seen since `mark` (an earlier `seen.length`) matching method and path. */
    since: (mark: number, method: string, path: string) => seen.slice(mark).filter(r => r.method === method && r.path === path),
    /** Streams the server still believes are connected. */
    openStreams: () => streams.size,
    /** Devices registered for push, by token. */
    devices,
    /** Let server time pass, so that issued access tokens expire. */
    advance(ms: number) { ahead += ms },
    /** End every session, as an administrator deactivating the account would. */
    revoke() { for (const session of sessions.values()) session.revoked = true },
    /** Every device session the server knows, revoked ones included. */
    sessions: () => [...sessions.values()],
    /** The signed-in session holding `token` shows a code, as Settings, Devices, Pair a phone does. */
    showCode: (token: string) => asOwner<{ id: string; code: string }>(token, "POST", "/auth/pairing"),
    /** That session reads, approves or declines its challenge. */
    pairing: (token: string, id: string, action?: "approve" | "deny") =>
      asOwner<{ status: string; verification_code: string | null; device_label: string; platform: string }>(
        token, action ? "POST" : "GET", `/auth/pairing/${id}${action ? `/${action}` : ""}`),
    /** Another device of the same user signs in; returns its session and tokens. */
    signInElsewhere(label: string, platform: string) {
      const session = signIn(label, platform)
      return { session, ...mint(session) }
    },
    /** End one session, as "Sign out" on its row in another device's list does. */
    revokeSession(id: string) {
      const session = sessions.get(id)
      if (!session) throw new Error(`no session ${id}`)
      session.revoked = true
    },
    /** Let a device be seen as unused for `ms`. */
    idle(id: string, ms: number) { sessions.get(id)!.last_used_at = iso(now() - ms) },
    async stop() {
      for (const stream of streams) stream.destroy()
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }
}

export type Backend = Awaited<ReturnType<typeof startBackend>>
