import { DurableObject } from 'cloudflare:workers'
import snapshot from '../backend-go/internal/demoseed/global100.json'
import { records } from './records.mjs'
import { workbooks } from './workbooks.mjs'
import { drafts } from './drafts.mjs'
import { authorize, failure, readBody, sessionSeconds } from './session.mjs'

// Only the public snapshot is shared. A visitor's edits never touch these rows.
const companies = snapshot.map(row => Object.freeze({ ...row, id: `company-${row.rank}` }))
const cookie = '__Host-opengtm-demo'
const sessionPath = '/demo/session'

function withCookie(response, value, seconds) {
  response.headers.set('Set-Cookie', `${cookie}=${value}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict; Path=/`)
  return response
}

function sessionInfo(session) {
  return Response.json({ workspaceId: session.workspaceId, expiresAt: session.expiresAt, serverTime: Date.now() })
}

function workspace(ctx) {
  if (ctx.method !== 'GET') return
  const id = ctx.workspaceId
  switch (ctx.url.pathname) {
    case '/auth/me':
      return Response.json({ id: 1, username: 'Visitor', is_admin: false, role: 'user' })
    case '/api/workspaces':
      return Response.json({ active_id: id, workspaces: [{ id, name: 'Global 100 demo', slug: 'global-100', is_active: true }] })
    case '/api/me/context':
      return Response.json({ user_id: '1', workspace_id: id, role: 'admin', is_owner: false })
    case '/api/flags':
      return Response.json({ automations_enabled: false, intent_poller_enabled: false, pg_lead_store: false, allow_legacy_outreach: false })
  }
}

export class Visitor extends DurableObject {
  // Only the Worker can call this RPC, on a newly generated ID. An expired or
  // revoked cookie must never be able to recreate the object it referred to.
  async start() {
    const createdAt = Date.now()
    const seconds = sessionSeconds(this.env.DEMO_TTL_SECONDS)
    const session = { createdAt, expiresAt: createdAt + seconds * 1000, workspaceId: crypto.randomUUID() }
    await this.ctx.storage.setAlarm(session.expiresAt)
    this.ctx.storage.kv.put('session', session)
    return withCookie(sessionInfo(session), this.ctx.id.toString(), seconds)
  }

  async alarm() {
    await this.ctx.storage.deleteAll()
  }

  async fetch(request) {
    const { method } = request
    const url = new URL(request.url)
    const bootstrap = url.pathname === sessionPath && method === 'POST'
    const end = url.pathname === sessionPath && method === 'DELETE'
    const { kv } = this.ctx.storage
    const session = kv.get('session')
    const now = Date.now()
    if (!session || now >= session.expiresAt) {
      if (session) await this.ctx.storage.deleteAll()
      return withCookie(failure(401, 'Session ended.'), '', 0)
    }
    if (!bootstrap && !authorize(request.headers, session.workspaceId)) return failure(403, 'Wrong demo workspace.')
    if (end) {
      await this.ctx.storage.deleteAll()
      await this.ctx.storage.deleteAlarm()
      return withCookie(new Response(null, { status: 204 }), '', 0)
    }
    if ((session.requests ?? 0) >= 600) return failure(429, 'Session request limit reached. End this session to start again.')
    session.requests = (session.requests ?? 0) + 1
    kv.put('session', session)
    if (bootstrap) return sessionInfo(session)

    // The outer Worker bounds writes. Recheck after reading so
    // expiry or a concurrent End session always wins over a delayed save.
    let body
    if (request.body) {
      body = await readBody(request)
      if (body instanceof Response) return body
      if (Date.now() >= session.expiresAt || !kv.get('session')) return failure(401, 'Session ended.')
    }
    const ctx = { ...session, url, method, body, companies, kv }
    return workspace(ctx) ?? records(ctx) ?? workbooks(ctx) ?? drafts(ctx) ?? failure(403, 'Unavailable in the public demo.')
  }
}

async function route(request, env) {
  const url = new URL(request.url)
  const { method, headers } = request
  const start = url.pathname === sessionPath && method === 'POST'
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) return failure(405, 'Unsupported method.')
  if (method !== 'GET' && headers.get('Origin') !== url.origin) return failure(403, 'Same-origin requests only.')
  if (url.search.length > 2048) return failure(414, 'Query too long.')
  if (request.body && (!headers.has('Content-Length') || Number(headers.get('Content-Length')) > 32768)) {
    return failure(413, 'Maximum request size is 32 KiB.')
  }
  const ip = headers.get('CF-Connecting-IP') ?? 'local'
  if (!(await env.REQUESTS.limit({ key: ip })).success) return failure(429, 'Slow down and retry in a minute.')
  const value = headers.get('Cookie')?.match(/(?:^|;\s*)__Host-opengtm-demo=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (value) {
    let id
    try { id = env.VISITORS.idFromString(value) } catch { return withCookie(failure(401, 'Invalid session.'), '', 0) }
    return env.VISITORS.get(id).fetch(request)
  }
  if (!start) return failure(401, 'Start a demo session first.')
  if (!(await env.STARTS.limit({ key: ip })).success) return failure(429, 'Too many new sessions. Try again in a minute.')
  return env.VISITORS.get(env.VISITORS.newUniqueId()).start()
}

export default {
  async fetch(request, env) {
    const result = await route(request, env)
    const response = new Response(result.body, result)
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    if (response.status === 429) response.headers.set('Retry-After', '60')
    return response
  }
}
