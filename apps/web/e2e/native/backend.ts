import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { defaultFor, fixtureFor } from "../a11y/fixtures/routes"

/**
 * A stand-in OpenGTM server on its own origin, speaking real HTTP: the browser
 * makes real cross-origin requests to it, with CORS preflights and Bearer tokens.
 * It implements the auth contract of apps/backend-go (/auth/token, /auth/refresh,
 * access tokens that expire) and answers /api/** from the a11y fixtures. It is
 * not the Go API: use e2e/real for that.
 */

export const USER = { username: "admin", password: "correct-horse-battery" }
const ACCESS_TTL_MS = 30 * 60_000 // ACCESS_TOKEN_EXPIRE_MINUTES default

export interface Seen { method: string; path: string; origin: string | null; authorization: string | null; status: number }

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

/**
 * `refreshTtlMs` makes refresh tokens JWTs that expire, as the Go API's are
 * (REFRESH_TOKEN_EXPIRE_MINUTES); without it they are opaque and never expire.
 */
export async function startBackend(accessTtlMs = ACCESS_TTL_MS, refreshTtlMs?: number) {
  let ahead = 0
  const now = () => Date.now() + ahead
  let serial = 0
  const access = new Map<string, number>() // token -> expiry
  const refresh = new Map<string, number>() // token -> expiry
  /** GET answers that replace the a11y fixtures, by path. */
  const answers = new Map<string, unknown>()
  const seen: Seen[] = []
  const streams = new Set<ServerResponse>()

  const mint = () => {
    const expires = now() + accessTtlMs
    const token = `${part({ alg: "none" })}.${part({ sub: USER.username, exp: Math.floor(expires / 1000), n: ++serial })}.e2e`
    access.set(token, expires)
    const lapses = refreshTtlMs === undefined ? Infinity : now() + refreshTtlMs
    const renewal = refreshTtlMs === undefined ? `refresh-${serial}`
      : `${part({ alg: "none" })}.${part({ sub: USER.username, type: "refresh", exp: Math.floor(lapses / 1000), n: serial })}.e2e`
    refresh.set(renewal, lapses)
    return { access_token: token, refresh_token: renewal, token_type: "bearer" }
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
        ? send(200, mint()) : send(401, { detail: "Incorrect username or password" })
    }
    if (path === "/auth/refresh" && req.method === "POST") {
      let token: unknown
      try { token = JSON.parse(text).refresh_token } catch { /* 401 below */ }
      return typeof token === "string" && (refresh.get(token) ?? 0) > now() ? send(200, mint()) : send(401, { detail: "Invalid refresh token" })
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

    const bearer = authorization?.replace(/^Bearer /, "") ?? ""
    if ((access.get(bearer) ?? 0) <= now()) return send(401, { detail: "Could not validate credentials" })
    if (path === "/api/events/ticket") return send(200, { ticket: `ticket-${++serial}` })
    const fixture = req.method === "GET" ? answers.get(path) ?? fixtureFor(path) : undefined
    send(200, fixture ?? defaultFor(path))
  })

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    origin,
    seen,
    answers,
    /** Requests seen since `mark` (an earlier `seen.length`) matching method and path. */
    since: (mark: number, method: string, path: string) => seen.slice(mark).filter(r => r.method === method && r.path === path),
    /** Streams the server still believes are connected. */
    openStreams: () => streams.size,
    /** Let server time pass, so that issued access tokens expire. */
    advance(ms: number) { ahead += ms },
    /** End every session, as an administrator deactivating the account would. */
    revoke() { access.clear(); refresh.clear() },
    async stop() {
      for (const stream of streams) stream.destroy()
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  }
}

export type Backend = Awaited<ReturnType<typeof startBackend>>
