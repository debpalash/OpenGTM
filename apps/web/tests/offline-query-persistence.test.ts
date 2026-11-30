import { expect, test } from "bun:test"
import { memoryKV } from "../src/lib/offline/kv"
import {
  QueryPersistence, isPersistable, lastRefreshed, refreshedLabel, scopeKey, selectForSnapshot,
  type CacheEntry, type CacheLimits, type CacheScope, type Snapshot,
} from "../src/lib/offline/query-persistence"

const limits: CacheLimits = { maxBytes: 200, maxQueryBytes: 120, maxAgeMs: 1000, maxScopes: 2 }
const scope = (overrides: Partial<CacheScope> = {}): CacheScope =>
  ({ server: "https://gtm.example.org", userId: 7, workspaceId: "ws-1", ...overrides })

/** An in-memory stand-in for the React Query cache. */
function cache(initial: CacheEntry[] = []) {
  const held = new Map(initial.map((entry) => [JSON.stringify(entry.key), entry]))
  return {
    held,
    entries: () => [...held.values()],
    restore: (entry: CacheEntry) => {
      const existing = held.get(JSON.stringify(entry.key))
      if (!existing || existing.updatedAt < entry.updatedAt) held.set(JSON.stringify(entry.key), entry)
    },
  }
}

test("only the record, outreach and run families are kept; settings and credentials never are", () => {
  expect(isPersistable(["outreach", "sequences"])).toBe(true)
  expect(isPersistable(["record-inspect", "ws-1", "company", "c1"])).toBe(true)
  expect(isPersistable(["jobs", "list", undefined])).toBe(true)
  expect(isPersistable(["meta", "context"])).toBe(true)
  expect(isPersistable(["providers"])).toBe(false)
  expect(isPersistable(["agent-access"])).toBe(false)
  expect(isPersistable(["source-settings"])).toBe(false)
  expect(isPersistable([{ scope: "outreach" }])).toBe(false)
})

test("a snapshot stays inside its size budget, preferring the most recently loaded results", () => {
  const body = (size: number) => "x".repeat(size - 2) // JSON adds two quotes
  const { queries, bytes } = selectForSnapshot([
    { key: ["outreach", "old"], data: body(100), updatedAt: 1 },
    { key: ["outreach", "newest"], data: body(100), updatedAt: 3 },
    { key: ["outreach", "newer"], data: body(90), updatedAt: 2 },
    { key: ["outreach", "huge"], data: body(121), updatedAt: 9 },
    { key: ["providers"], data: "secret", updatedAt: 9 },
    { key: ["outreach", "pending"], data: undefined, updatedAt: 9 },
  ], limits)
  expect(queries.map((query) => query.key[1])).toEqual(["newest", "newer"])
  expect(bytes).toBe(190)
  expect(bytes).toBeLessThanOrEqual(limits.maxBytes)
})

test("a result that cannot be serialised is skipped without losing the rest", () => {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  const { queries } = selectForSnapshot([
    { key: ["outreach", "bad"], data: circular, updatedAt: 2 },
    { key: ["outreach", "good"], data: { ok: true }, updatedAt: 1 },
  ], limits)
  expect(queries.map((query) => query.key[1])).toEqual(["good"])
})

test("what one session loads is shown again after a restart, in the same scope only", async () => {
  const kv = memoryKV()
  const first = cache([{ key: ["outreach", "sequences"], data: { sequences: ["a"] }, updatedAt: 50 }])
  const writer = new QueryPersistence({ kv, client: first, limits, now: () => 100 })
  expect(await writer.open(scope())).toBeNull()
  await writer.flush()

  const restarted = cache()
  const reader = new QueryPersistence({ kv, client: restarted, limits, now: () => 200 })
  expect(await reader.open(scope())).toBe(100)
  expect(restarted.entries()).toEqual([{ key: ["outreach", "sequences"], data: { sequences: ["a"] }, updatedAt: 50 }])

  // Another account, workspace or server on the same device sees none of it.
  for (const other of [scope({ userId: 8 }), scope({ workspaceId: "ws-2" }), scope({ server: "https://other.example.org" })]) {
    const elsewhere = cache()
    expect(await new QueryPersistence({ kv, client: elsewhere, limits, now: () => 200 }).open(other)).toBeNull()
    expect(elsewhere.entries()).toEqual([])
  }
})

test("a snapshot filed under the wrong scope is not restored", async () => {
  const kv = memoryKV()
  const stolen: Snapshot = {
    v: 1, scope: scope({ userId: 8 }), savedAt: 100, bytes: 4,
    queries: [{ key: ["outreach", "sequences"], updatedAt: 50, json: "true" }],
  }
  await kv.set(scopeKey(scope()), stolen)
  const client = cache()
  expect(await new QueryPersistence({ kv, client, limits, now: () => 150 }).open(scope())).toBeNull()
  expect(client.entries()).toEqual([])
})

test("restoring never replaces newer data already in memory", async () => {
  const kv = memoryKV()
  const writer = new QueryPersistence({
    kv, limits, now: () => 100,
    client: cache([{ key: ["outreach", "sequences"], data: "stored", updatedAt: 50 }]),
  })
  await writer.open(scope())
  await writer.flush()
  const live = cache([{ key: ["outreach", "sequences"], data: "fresh", updatedAt: 90 }])
  await new QueryPersistence({ kv, client: live, limits, now: () => 110 }).open(scope())
  expect(live.entries()[0].data).toBe("fresh")
})

test("an expired snapshot is deleted instead of shown", async () => {
  const kv = memoryKV()
  const writer = new QueryPersistence({
    kv, limits, now: () => 100,
    client: cache([{ key: ["outreach", "sequences"], data: "old", updatedAt: 50 }]),
  })
  await writer.open(scope())
  await writer.flush()
  const later = cache()
  const reader = new QueryPersistence({ kv, client: later, limits, now: () => 100 + limits.maxAgeMs + 1 })
  expect(await reader.open(scope())).toBeNull()
  expect(later.entries()).toEqual([])
  // Opening another scope prunes the expired one from the device.
  await reader.open(scope({ workspaceId: "ws-2" }))
  expect(await kv.keys()).toEqual([])
})

test("writing the snapshot again without a connection does not extend how long it is kept", async () => {
  const kv = memoryKV()
  let now = 100
  const held = cache([{ key: ["outreach", "sequences"], data: "loaded at 50", updatedAt: 50 }])
  const persistence = new QueryPersistence({ kv, client: held, limits, now: () => now })
  await persistence.open(scope())
  await persistence.flush()

  // The app is opened and backgrounded every so often with no connection:
  // each time the same data is restored and written back.
  for (now = 400; now <= 50 + limits.maxAgeMs; now += 300) {
    const reopened = cache()
    const offline = new QueryPersistence({ kv, client: reopened, limits, now: () => now })
    expect(await offline.open(scope())).not.toBeNull()
    expect(reopened.entries()[0].updatedAt).toBe(50)
    await offline.flush()
  }

  // Past the limit, counted from when the data came from the server.
  now = 50 + limits.maxAgeMs + 1
  const late = cache()
  expect(await new QueryPersistence({ kv, client: late, limits, now: () => now }).open(scope())).toBeNull()
  expect(late.entries()).toEqual([])
  expect(await kv.keys()).toEqual([])
})

test("only the most recently used scopes stay on the device", async () => {
  const kv = memoryKV()
  let now = 0
  const persistence = new QueryPersistence({
    kv, limits, now: () => now,
    client: cache([{ key: ["outreach", "sequences"], data: 1, updatedAt: 1 }]),
  })
  for (const workspaceId of ["ws-1", "ws-2", "ws-3"]) {
    now += 10
    await persistence.open(scope({ workspaceId }))
    await persistence.flush()
  }
  expect((await kv.keys()).sort()).toEqual([scopeKey(scope({ workspaceId: "ws-2" })), scopeKey(scope({ workspaceId: "ws-3" }))].sort())
})

test("closing before the cache is cleared keeps the snapshot; signing out removes it for that server", async () => {
  const kv = memoryKV()
  const client = cache([{ key: ["outreach", "sequences"], data: 1, updatedAt: 1 }])
  const scheduled: (() => void)[] = []
  const persistence = new QueryPersistence({
    kv, client, limits, now: () => 10,
    schedule: (run) => { scheduled.push(run); return () => { scheduled.length = 0 } },
  })
  await persistence.open(scope())
  await persistence.flush()

  // Workspace switch: the pending write is dropped and the emptied cache is never saved.
  persistence.touch()
  persistence.close()
  client.held.clear()
  expect(scheduled).toEqual([])
  persistence.touch()
  await persistence.flush()
  expect(((await kv.get(scopeKey(scope()))) as Snapshot).queries).toHaveLength(1)

  // Another server's cache on the same device is not this sign-out's to remove.
  const other = scope({ server: "https://other.example.org" })
  await kv.set(scopeKey(other), { v: 1, scope: other, savedAt: 10, bytes: 0, queries: [] } satisfies Snapshot)
  await persistence.clear(scope().server)
  expect(await kv.keys()).toEqual([scopeKey(other)])
})

test("storage that fails leaves the app running without a cache", async () => {
  const broken = {
    get: async () => { throw new Error("blocked") },
    set: async () => { throw new Error("quota") },
    delete: async () => { throw new Error("blocked") },
    keys: async () => { throw new Error("blocked") },
  }
  const persistence = new QueryPersistence({ kv: broken, client: cache(), limits, now: () => 1 })
  expect(await persistence.open(scope())).toBeNull()
  await persistence.flush()
  await persistence.clear(scope().server)
})

test("the last refresh is the oldest load on screen, worded for today or another day", () => {
  expect(lastRefreshed([300, 100, 200])).toBe(100)
  expect(lastRefreshed([0, 0])).toBeNull()
  expect(lastRefreshed([])).toBeNull()
  const now = new Date(2026, 10, 30, 15, 0).getTime()
  expect(refreshedLabel(new Date(2026, 10, 30, 14, 32).getTime(), now, "en-US")).toMatch(/^at 2:32\sPM$/)
  expect(refreshedLabel(new Date(2026, 10, 29, 9, 5).getTime(), now, "en-US")).toMatch(/^on Nov 29 at 9:05\sAM$/)
})
