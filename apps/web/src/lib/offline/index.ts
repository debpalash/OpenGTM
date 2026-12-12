// Offline support for the shared web/desktop/mobile bundle.
//
// What is kept on the device, and where:
//  - Connectivity (memory): device network + server reachability.
//  - Read cache (IndexedDB "opengtm-offline"): last-loaded results of the
//    allowlisted query families, one bounded snapshot per server + account +
//    workspace. Native shells only; see offlineReadsEnabled.
//  - Identity (localStorage): the signed-in user's public profile and
//    workspace list, so a native shell can open its cached workspace without a
//    connection. Never a token: session secrets stay in lib/auth.ts.
//  - Outreach drafts (localStorage): see outreach-drafts.ts. All builds.
//
// Entry points for other modules (session resume, sign-out, device revocation):
//  flushOfflineCache()  write the read cache now (app is being backgrounded)
//  recheckConnectivity() ask the server now (app resumed)
//  clearOfflineData()   remove what this device stores for the server

import { useSyncExternalStore } from "react"
import { onlineManager, type QueryClient } from "@tanstack/react-query"
import { onEventStreamFailure } from "../events"
import { connection, nativeClient, profileKey } from "../native-connection"
import { Connectivity } from "./connectivity"
import { durableKV } from "./kv"
import { DraftStore, type DraftScope } from "./outreach-drafts"
import { CACHE_LIMITS, PERSISTED_ROOTS, QueryPersistence, isPersistable, lastRefreshed, scopeKey } from "./query-persistence"

/** The server this window talks to: the native connection, or the page's own origin in a browser. */
export const offlineServer = connection ?? window.location.origin

function localFlag(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

/**
 * Whether last-loaded data is written to the device. On in the desktop and
 * mobile shells, whose bundle opens without a network. Off in the browser
 * build: a browser tab cannot reload offline (there is no service worker), so
 * a persisted copy would add data at rest on possibly shared computers without
 * making anything reachable. The localStorage switch exists so the browser
 * end-to-end suite can exercise the code the native shells run.
 */
export const offlineReadsEnabled = nativeClient || localFlag("opengtm.offline-reads") === "on"

export const connectivity = new Connectivity({
  deviceOnline: () => navigator.onLine !== false,
  probe: async () => {
    // Before a native window connects, its origin only serves the bundled UI.
    // A failed launcher request must not probe that origin as an OpenGTM API.
    if (nativeClient && !connection) return navigator.onLine !== false
    // Any HTTP answer means the selected server is reachable.
    return fetch("/auth/setup/status", { cache: "no-store", signal: AbortSignal.timeout(8000) })
      .then(() => true, () => false)
  },
  now: Date.now,
  schedule: (run, delayMs) => {
    const timer = window.setTimeout(run, delayMs)
    return () => window.clearTimeout(timer)
  },
})

export function useConnectivity() {
  return useSyncExternalStore(connectivity.subscribe, connectivity.getSnapshot)
}

export const recheckConnectivity = () => connectivity.check()

// Access storage inside DraftStore's guarded operations. A blocked getter must
// report a failed save so the editor keeps its navigation guard active.
export const draftStore = new DraftStore({
  get length() { return window.localStorage.length },
  getItem: key => window.localStorage.getItem(key),
  key: index => window.localStorage.key(index),
  removeItem: key => window.localStorage.removeItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
})

// ── Read cache ────────────────────────────────────────────────────────────

let client: QueryClient | null = null
let persistence: QueryPersistence | null = null
let openScope: string | null = null

/** Wire connectivity and persistence to the query client. Call once, before rendering. */
export function startOffline(queryClient: QueryClient): void {
  if (client) return
  client = queryClient

  // Connectivity is the single source of truth for React Query: while the
  // server is unreachable, queries pause and keep their data instead of
  // failing, and resume when it answers again.
  onlineManager.setEventListener((setOnline) => {
    setOnline(connectivity.getSnapshot().online)
    return connectivity.subscribe(() => setOnline(connectivity.getSnapshot().online))
  })
  window.addEventListener("online", () => void connectivity.deviceChanged())
  window.addEventListener("offline", () => void connectivity.deviceChanged())

  const failedOnNetwork = (action: object) =>
    "error" in action && action.error instanceof TypeError
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && failedOnNetwork(event.action)) connectivity.suspectFailure()
    if (event.type === "removed" || (event.type === "updated" && event.action.type === "success")) persistence?.touch()
  })
  queryClient.getMutationCache().subscribe((event) => {
    if (event.type === "updated" && failedOnNetwork(event.action)) connectivity.suspectFailure()
  })
  // A screen nobody touches makes no requests. Its live-update stream dropping
  // is then the only sign of a lost connection, and a webview may go on
  // reporting navigator.onLine as true.
  onEventStreamFailure(() => connectivity.suspectFailure())

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushOfflineCache()
    else if (!connectivity.getSnapshot().online) void connectivity.check()
  })
  window.addEventListener("pagehide", () => void flushOfflineCache())

  if (!offlineReadsEnabled) return
  // Keep what the snapshot keeps: without this, results nobody is looking at
  // leave memory after five minutes and the next snapshot loses them.
  for (const root of PERSISTED_ROOTS) queryClient.setQueryDefaults([root], { gcTime: 24 * 60 * 60 * 1000 })
  persistence = new QueryPersistence({
    kv: durableKV("opengtm-offline"),
    client: {
      entries: () => queryClient.getQueryCache().getAll()
        .filter((query) => query.state.status === "success" && query.state.data !== undefined)
        .map((query) => ({ key: query.queryKey, data: query.state.data, updatedAt: query.state.dataUpdatedAt })),
      restore: ({ key, data, updatedAt }) => {
        const existing = queryClient.getQueryState(key)
        if (existing?.data !== undefined && existing.dataUpdatedAt >= updatedAt) return
        queryClient.setQueryData(key, data, { updatedAt })
        // Shown immediately, refreshed as soon as the server can be asked.
        void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" })
      },
    },
  })
}

/** Restore and start persisting the read cache for the signed-in account and workspace. */
export async function openOfflineScope(userId: number | string, workspaceId: string): Promise<void> {
  if (!persistence) return
  const scope = { server: offlineServer, userId, workspaceId }
  if (openScope === scopeKey(scope)) return
  openScope = scopeKey(scope)
  // Storage that never answers must not hold the app on its loading screen.
  await Promise.race([persistence.open(scope), new Promise((resolve) => setTimeout(resolve, 1500))])
  // Results that arrived while the scope was being opened are written too.
  if (openScope === scopeKey(scope)) persistence.touch()
}

/** Stop persisting. Call before clearing the query cache on a context change. */
export function closeOfflineScope(): void {
  openScope = null
  persistence?.close()
}

export async function flushOfflineCache(): Promise<void> {
  await persistence?.flush()
}

// ── Identity for an offline start ─────────────────────────────────────────

const IDENTITY_KEY = profileKey("opengtm.offline-identity")
export interface RememberedIdentity<User, Workspace> { user: User; workspaces: Workspace[] }

/** Call when the server has just confirmed who is signed in. */
export function rememberIdentity<User extends { id: number }, Workspace>(identity: RememberedIdentity<User, Workspace>): void {
  if (!offlineReadsEnabled) return
  try { localStorage.setItem(IDENTITY_KEY, JSON.stringify({ ...identity, confirmedAt: Date.now() })) } catch { /* blocked storage */ }
}

/**
 * The identity to open without a connection, or null once the server has not
 * confirmed it for as long as the read cache is kept: a device that stays
 * offline does not go on showing an account indefinitely.
 */
export function recallIdentity<User extends { id: number }, Workspace>(): RememberedIdentity<User, Workspace> | null {
  if (!offlineReadsEnabled) return null
  try {
    const identity = JSON.parse(localStorage.getItem(IDENTITY_KEY) ?? "null")
    if (!identity || typeof identity.user?.id !== "number" || !Array.isArray(identity.workspaces)) return null
    return Date.now() - identity.confirmedAt <= CACHE_LIMITS.maxAgeMs ? identity : null
  } catch { return null }
}

// ── Removal ───────────────────────────────────────────────────────────────

/**
 * Remove what this device stores for the current server. The read cache and
 * remembered identity always go. Unsaved drafts go on an explicit sign-out
 * (`drafts: true`); an expired session keeps them so the same account can
 * finish its edits after signing in again.
 */
export async function clearOfflineData(options: { drafts: boolean; userId?: number | string }): Promise<void> {
  openScope = null
  try { localStorage.removeItem(IDENTITY_KEY) } catch { /* blocked storage */ }
  if (options.drafts) draftStore.clear(offlineServer, options.userId)
  await persistence?.clear(offlineServer)
}

export const draftScope = (userId: number | string, workspaceId: string): DraftScope =>
  ({ server: offlineServer, userId, workspaceId })

// ── Freshness ─────────────────────────────────────────────────────────────

/** When the records on screen were last loaded from the server, or null when nothing is loaded. */
export function readLastRefreshed(queryClient: QueryClient): number | null {
  const loaded = queryClient.getQueryCache().getAll().filter((query) => query.state.data !== undefined)
  const visible = loaded.filter((query) => query.getObserversCount() > 0)
  const records = visible.filter((query) => isPersistable(query.queryKey) && query.queryKey[0] !== "meta")
  const shown = records.length ? records : visible.length ? visible : loaded
  return lastRefreshed(shown.map((query) => query.state.dataUpdatedAt))
}

export { CACHE_LIMITS }
