// Bounded, scoped persistence of selected React Query results so the screens a
// phone needs keep their last-loaded data without a connection.
//
// One snapshot is kept per scope (server + account + workspace). A snapshot
// only ever holds allowlisted query families, is capped in size and age, and
// is restored only into the scope that wrote it.

import type { KV } from "./kv"

/** Query families (first key segment) worth keeping offline: workspace role,
 * company and people records, outreach sequences and drafts, and runs. */
export const PERSISTED_ROOTS: ReadonlySet<string> = new Set([
  "meta",
  "records", "record-inspect", "record-overview", "record-history",
  "company-people", "company-outreach", "record-sequences",
  "outreach",
  "jobs", "workbook-run-review",
])

export interface CacheLimits {
  /** Largest snapshot per scope, in JSON characters. */
  maxBytes: number
  /** A single query result above this is not kept. */
  maxQueryBytes: number
  /** Snapshots older than this are deleted instead of restored. */
  maxAgeMs: number
  /** Most recently used scopes kept per device. */
  maxScopes: number
}

export const CACHE_LIMITS: CacheLimits = {
  maxBytes: 4_000_000,
  maxQueryBytes: 750_000,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxScopes: 3,
}

export interface CacheScope { server: string; userId: number | string; workspaceId: string }
export interface CacheEntry { key: readonly unknown[]; data: unknown; updatedAt: number }
interface StoredQuery { key: readonly unknown[]; updatedAt: number; json: string }
/**
 * `savedAt` is when the snapshot was written and orders scopes by recent use.
 * `loadedAt` is when its newest result came from the server and decides when
 * the snapshot expires: writing it again without a connection does not extend
 * how long the data is kept.
 */
export interface Snapshot { v: 1; scope: CacheScope; savedAt: number; loadedAt?: number; bytes: number; queries: StoredQuery[] }

const expired = (snapshot: Snapshot, now: number, limits: CacheLimits) =>
  now - Math.min(snapshot.savedAt, snapshot.loadedAt ?? snapshot.savedAt) > limits.maxAgeMs

export interface CacheClient {
  /** Successful queries currently in memory. */
  entries(): CacheEntry[]
  /** Put a stored result back unless memory already holds newer data. */
  restore(entry: CacheEntry): void
}

export const scopeKey = (scope: CacheScope) => JSON.stringify([scope.server, String(scope.userId), scope.workspaceId])

function parseScopeKey(key: string): string[] | null {
  try {
    const parts: unknown = JSON.parse(key)
    return Array.isArray(parts) && parts.length === 3 && parts.every((part) => typeof part === "string") ? parts : null
  } catch { return null }
}

export function isPersistable(key: readonly unknown[]): boolean {
  return typeof key[0] === "string" && PERSISTED_ROOTS.has(key[0])
}

/** Newest results first, until the size budget is spent. */
export function selectForSnapshot(entries: CacheEntry[], limits: CacheLimits): { queries: StoredQuery[]; bytes: number } {
  const candidates: StoredQuery[] = []
  for (const entry of entries) {
    if (entry.data === undefined || !isPersistable(entry.key)) continue
    let json: string | undefined
    try { json = JSON.stringify(entry.data) } catch { continue }
    if (json === undefined || json.length > limits.maxQueryBytes) continue
    candidates.push({ key: entry.key, updatedAt: entry.updatedAt, json })
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt)
  const queries: StoredQuery[] = []
  let bytes = 0
  for (const candidate of candidates) {
    if (bytes + candidate.json.length > limits.maxBytes) continue
    bytes += candidate.json.length
    queries.push(candidate)
  }
  return { queries, bytes }
}

function validSnapshot(value: unknown, scope: CacheScope, now: number, limits: CacheLimits): Snapshot | null {
  const snapshot = value as Snapshot | undefined
  if (!snapshot || snapshot.v !== 1 || !Array.isArray(snapshot.queries) || typeof snapshot.savedAt !== "number") return null
  if (!snapshot.scope || scopeKey(snapshot.scope) !== scopeKey(scope)) return null
  if (expired(snapshot, now, limits)) return null
  return snapshot
}

export class QueryPersistence {
  private scope: CacheScope | null = null
  private cancelWrite: (() => void) | null = null
  private kv: KV
  private client: CacheClient
  private limits: CacheLimits
  private now: () => number
  private schedule: (run: () => void, delayMs: number) => () => void

  constructor(options: {
    kv: KV
    client: CacheClient
    limits?: CacheLimits
    now?: () => number
    schedule?: (run: () => void, delayMs: number) => () => void
  }) {
    this.kv = options.kv
    this.client = options.client
    this.limits = options.limits ?? CACHE_LIMITS
    this.now = options.now ?? Date.now
    this.schedule = options.schedule ?? ((run, delayMs) => {
      const timer = setTimeout(run, delayMs)
      return () => clearTimeout(timer)
    })
  }

  /** Start persisting for this scope and restore what it stored earlier.
   * Resolves with the time that snapshot was written, or null when none was usable. */
  async open(scope: CacheScope): Promise<number | null> {
    this.close()
    this.scope = scope
    const key = scopeKey(scope)
    let restoredAt: number | null = null
    try {
      const stored = await this.kv.get(key)
      const snapshot = validSnapshot(stored, scope, this.now(), this.limits)
      // The account or workspace may have changed while storage was read.
      if (this.scope !== scope) return null
      if (stored !== undefined && !snapshot) await this.kv.delete(key)
      if (snapshot) {
        for (const stored of snapshot.queries) {
          if (!isPersistable(stored.key)) continue
          try {
            this.client.restore({ key: stored.key, data: JSON.parse(stored.json), updatedAt: stored.updatedAt })
          } catch { /* one unreadable entry does not block the rest */ }
        }
        restoredAt = snapshot.savedAt
      }
      await this.prune(key)
    } catch { /* storage unavailable: run without a persisted cache */ }
    return restoredAt
  }

  /** Stop writing. Call before clearing the in-memory cache so an empty state is never saved over a good snapshot. */
  close(): void {
    this.cancelWrite?.()
    this.cancelWrite = null
    this.scope = null
  }

  /** The in-memory cache changed; write soon. */
  touch(): void {
    if (!this.scope || this.cancelWrite) return
    this.cancelWrite = this.schedule(() => {
      this.cancelWrite = null
      void this.flush()
    }, 1500)
  }

  /** Write now (app backgrounded, page hidden). */
  async flush(): Promise<void> {
    const scope = this.scope
    if (!scope) return
    this.cancelWrite?.()
    this.cancelWrite = null
    const { queries, bytes } = selectForSnapshot(this.client.entries(), this.limits)
    const savedAt = this.now()
    const loadedAt = queries.length ? Math.max(...queries.map((query) => query.updatedAt)) : savedAt
    const snapshot: Snapshot = { v: 1, scope, savedAt, loadedAt, bytes, queries }
    try { await this.kv.set(scopeKey(scope), snapshot) } catch { /* quota or blocked storage: keep running in memory */ }
  }

  /** Remove every snapshot for a server (sign-out, revoked session), or for one account on it. */
  async clear(server: string, userId?: number | string): Promise<void> {
    this.close()
    try {
      for (const key of await this.kv.keys()) {
        const parts = parseScopeKey(key)
        if (!parts || (parts[0] === server && (userId === undefined || parts[1] === String(userId)))) await this.kv.delete(key)
      }
    } catch { /* nothing stored */ }
  }

  /** Drop expired snapshots and all but the most recently written scopes. */
  private async prune(current: string): Promise<void> {
    const kept: { key: string; savedAt: number }[] = []
    for (const key of await this.kv.keys()) {
      if (key === current) continue
      const snapshot = await this.kv.get(key) as Snapshot | undefined
      if (!parseScopeKey(key) || !snapshot || typeof snapshot.savedAt !== "number" ||
          expired(snapshot, this.now(), this.limits)) await this.kv.delete(key)
      else kept.push({ key, savedAt: snapshot.savedAt })
    }
    kept.sort((a, b) => b.savedAt - a.savedAt)
    for (const { key } of kept.slice(Math.max(0, this.limits.maxScopes - 1))) await this.kv.delete(key)
  }
}

/** Oldest successful load among the results on screen: everything shown is at least this fresh. */
export function lastRefreshed(updatedAt: number[]): number | null {
  const times = updatedAt.filter((time) => time > 0)
  return times.length ? Math.min(...times) : null
}

/** "at 2:32 PM" for today, "on Nov 29 at 2:32 PM" for any other day. */
export function refreshedLabel(time: number, now: number, locale?: string): string {
  const then = new Date(time)
  const today = new Date(now)
  const clock = then.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })
  if (then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate()) {
    return `at ${clock}`
  }
  return `on ${then.toLocaleDateString(locale, { month: "short", day: "numeric" })} at ${clock}`
}
