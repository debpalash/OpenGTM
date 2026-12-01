// What happens on this device when its session ends.
//
// A session ends in three ways: the user signs out here, the user leaves the
// server on a phone ("Switch server"), or the server stops accepting this
// device: it was revoked from another device, it expired, or the account was
// disabled. In every case lib/auth removes the stored tokens and then calls
// each listener registered here. Anything that keeps a user's data on the
// device outside the React Query cache (an offline cache, queued drafts, a push
// registration) registers a listener and removes its data there, so that
// nothing of a signed-out user outlives the session.
//
// This module imports nothing from the app, so any feature can depend on it.

export type SessionEndReason =
  /** The user chose Sign out on this device. */
  | "signed-out"
  /** The user left this server on a phone. */
  | "switched-server"
  /** The server refused the session: revoked elsewhere, expired, or the account was disabled. */
  | "revoked"

export interface SessionEnd {
  reason: SessionEndReason
  /** The server origin of a native connection; null in the browser. */
  connection: string | null
}

type Listener = (end: SessionEnd) => void | Promise<void>

const listeners = new Set<Listener>()
const NOTICE = "opengtm.session-ended"

/** Run `listener` whenever the session on this device ends. Returns the unsubscribe function. */
export function onSessionEnded(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Tell every listener the session has ended. Resolves when all of them have
 * finished; one that throws does not stop the others, and never the sign-out.
 */
export async function sessionEnded(end: SessionEnd): Promise<void> {
  if (end.reason === "revoked") {
    try { sessionStorage.setItem(NOTICE, end.reason) } catch { /* Storage is unavailable: no notice. */ }
  }
  await Promise.all([...listeners].map(async listener => {
    try { await listener(end) } catch (error) {
      console.warn("OpenGTM could not finish removing local data after the session ended.", error)
    }
  }))
}

/** True after the server ended the session, until `takeSessionEndNotice` is called. */
export function sessionEndNoticePending(): boolean {
  try { return sessionStorage.getItem(NOTICE) !== null } catch { return false }
}

/** True once after the server ended the session, so the sign-in page can say why it is showing. */
export function takeSessionEndNotice(): boolean {
  const pending = sessionEndNoticePending()
  try { sessionStorage.removeItem(NOTICE) } catch { /* Nothing was stored. */ }
  return pending
}
