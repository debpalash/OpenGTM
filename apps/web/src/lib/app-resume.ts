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
  now?: () => number
}

export function createResumeHandler(actions: ResumeActions) {
  const now = actions.now ?? Date.now
  let pausedAt: number | null = null
  return {
    pause() { pausedAt = now() },
    async resume() {
      // A resume with no recorded pause is treated as a long absence.
      const longAway = pausedAt === null || now() - pausedAt >= REFRESH_AFTER_AWAY_MS
      pausedAt = null
      if (!actions.signedIn()) return
      try { await actions.renew() } catch {
        // Offline, or the session ended: requests report it in the usual way.
      }
      if (!actions.signedIn()) return
      actions.reconnect(longAway)
      if (longAway) actions.refetch()
    }
  }
}

/** Subscribe to the mobile shell's pause and resume events. Does nothing on web and desktop. */
export async function watchAppResume(): Promise<void> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true" || !mobileSession()) return
  const { App } = await import("@capacitor/app")
  const handler = createResumeHandler({
    signedIn: () => getToken() !== null,
    renew: renewSessionIfNeeded,
    reconnect: reconnectEventStreams,
    refetch: () => void queryClient.invalidateQueries()
  })
  await App.addListener("pause", handler.pause)
  await App.addListener("resume", () => void handler.resume())
}
