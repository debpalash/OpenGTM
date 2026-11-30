// What a phone does when the app returns to the foreground.
//
// While the app is suspended its timers stop and its sockets go quiet, so the
// access token may have expired, event streams may be dead, and the screen shows
// whatever was loaded before. React Query's focus refetch covers stale queries
// when the webview reports a visibility change; this covers the rest and does
// not depend on that event.

import { getToken, renewSessionIfNeeded } from "./auth"
import { reconnectEventStreams } from "./events"
import { mobileSession } from "./mobile-session"
import { queryClient } from "./query-client"

/** Matches the query staleTime: after this long away, what is on screen is refreshed. */
export const REFRESH_AFTER_AWAY_MS = 30_000

export interface ResumeActions {
  signedIn(): boolean
  renew(): Promise<void>
  /** `force` replaces streams that still look open. */
  reconnect(force: boolean): void
  refetch(): void
  /** The app is leaving the foreground and may be ended: write what must outlive it. */
  persist?(): void
  /** Ask the server whether it answers. Without it the server is assumed reachable. */
  reachable?(): Promise<boolean>
  now?: () => number
}

export function createResumeHandler(actions: ResumeActions) {
  const now = actions.now ?? Date.now
  let pausedAt: number | null = null
  // Set while a return to the app could not reach the server: `true` when the
  // absence was long enough that everything is refreshed once it answers.
  let owed: boolean | null = null
  const catchUp = async (longAway: boolean) => {
    if (!actions.signedIn()) return
    try { await actions.renew() } catch {
      // Offline, or the session ended: requests report it in the usual way.
    }
    if (!actions.signedIn()) return
    actions.reconnect(longAway)
    if (longAway) actions.refetch()
  }
  return {
    pause() {
      pausedAt = now()
      actions.persist?.()
    },
    async resume() {
      // A resume with no recorded pause is treated as a long absence.
      const longAway = pausedAt === null || now() - pausedAt >= REFRESH_AFTER_AWAY_MS
      pausedAt = null
      const reachable = actions.reachable ? await actions.reachable().catch(() => false) : true
      if (!reachable) {
        // Nothing can be renewed or reloaded yet; what is on screen stays.
        owed = owed === true || longAway
        return
      }
      owed = null
      await catchUp(longAway)
    },
    /** The server answers again after a resume that could not reach it. */
    async reconnected() {
      if (owed === null) return
      const longAway = owed
      owed = null
      await catchUp(longAway)
    }
  }
}

/** What lib/offline lends to pause and resume. */
export interface OfflineHooks {
  /** Write the read cache now. */
  flush(): Promise<void>
  /** Ask the server now; resolves true when it answers. */
  recheck(): Promise<boolean>
  /** Run `listener` each time the server becomes reachable again. */
  onReconnect(listener: () => void): void
}

/** Subscribe to the mobile shell's pause and resume events. Does nothing on web and desktop. */
export async function watchAppResume(offline: OfflineHooks): Promise<void> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true" || !mobileSession()) return
  const { App } = await import("@capacitor/app")
  const handler = createResumeHandler({
    signedIn: () => getToken() !== null,
    renew: renewSessionIfNeeded,
    reconnect: reconnectEventStreams,
    refetch: () => void queryClient.invalidateQueries(),
    // Android and iOS may end a backgrounded app without another event.
    persist: () => void offline.flush(),
    reachable: offline.recheck
  })
  offline.onReconnect(() => void handler.reconnected())
  await App.addListener("pause", handler.pause)
  await App.addListener("resume", () => void handler.resume())
}
