// Opt-in phone notifications for one account on one server.
//
// Nothing here runs until the user turns notifications on in settings: that is
// the only place the operating system's permission prompt is requested. After
// that the device token is kept registered with the server for the workspace on
// screen, and removed again at sign-out. The device and the server are reached
// through `PushDeps`, so the rules below are tested without either.

export const PUSH_EVENTS = ["run.completed", "run.failed", "draft.review"] as const
export type PushEvent = (typeof PUSH_EVENTS)[number]
export type PushPermission = "granted" | "denied" | "prompt"
export type PushPlatform = "android" | "ios"

/** What is remembered on the device, per server and account. Not a credential. */
export interface StoredPush {
  enabled: boolean
  events: PushEvent[]
  /** Off by default: the lock screen then shows a generic line and nothing from a record. */
  showDetails: boolean
  /** The token last registered, so sign-out can remove it. */
  token?: string
}

export interface PushRegistration {
  platform: PushPlatform
  token: string
  origin: string
  events: PushEvent[]
  show_details: boolean
}

export interface PushDeps {
  platform: PushPlatform
  /** The server as this device knows it; notifications carry it back so a tap opens the right server. */
  origin: string
  /** Platforms the server can deliver to. Empty when it has no credentials, or predates the feature. */
  serverPlatforms(): Promise<string[]>
  /** Whether this build of the app can receive notifications at all. */
  deviceSupported(): Promise<boolean>
  checkPermission(): Promise<PushPermission>
  /** Shows the operating system's prompt the first time. */
  requestPermission(): Promise<PushPermission>
  deviceToken(): Promise<string>
  /** Invalidate the token on the device, so nothing more is delivered to it. */
  dropDeviceToken(): Promise<void>
  register(registration: PushRegistration): Promise<void>
  unregister(token: string): Promise<void>
  load(): StoredPush | null
  save(value: StoredPush): void
}

export type PushStatus =
  /** The server or this build cannot deliver: settings show nothing. */
  | "unavailable"
  | "off"
  | "working"
  | "on"
  /** The user, or the phone's settings, refused the permission. */
  | "denied"
  | "failed"

export interface PushState { status: PushStatus; events: PushEvent[]; showDetails: boolean; error?: string }

const DEFAULTS: StoredPush = { enabled: false, events: [...PUSH_EVENTS], showDetails: false }

function clean(value: StoredPush | null): StoredPush {
  if (!value || typeof value !== "object") return { ...DEFAULTS }
  const events = Array.isArray(value.events) ? PUSH_EVENTS.filter(event => value.events.includes(event)) : [...PUSH_EVENTS]
  return {
    enabled: value.enabled === true, events, showDetails: value.showDetails === true,
    ...(typeof value.token === "string" && value.token && { token: value.token })
  }
}

export function parseStoredPush(raw: string | null): StoredPush | null {
  if (!raw) return null
  try { return clean(JSON.parse(raw)) } catch { return null }
}

const message = (reason: unknown) => reason instanceof Error && reason.message ? reason.message : "Could not set up notifications."

export function createPushController(deps: PushDeps) {
  let stored = clean(deps.load())
  let state: PushState = { status: "unavailable", events: stored.events, showDetails: stored.showDetails }
  const listeners = new Set<() => void>()
  // One operation at a time, in the order requested.
  let queue: Promise<void> = Promise.resolve()
  const run = (work: () => Promise<void>) => {
    queue = queue.then(work).catch(reason => { show("failed", message(reason)) })
    return queue
  }

  function show(status: PushStatus, error?: string) {
    state = { status, events: stored.events, showDetails: stored.showDetails, ...(error && { error }) }
    for (const listener of listeners) listener()
  }
  function keep(next: Partial<StoredPush>) {
    stored = { ...stored, ...next }
    if (next.token === undefined && "token" in next) delete stored.token
    deps.save(stored)
  }
  async function available() {
    try {
      return (await deps.serverPlatforms()).includes(deps.platform) && await deps.deviceSupported()
    } catch { return false }
  }
  async function registerDevice() {
    const token = await deps.deviceToken()
    await deps.register({ platform: deps.platform, token, origin: deps.origin, events: stored.events, show_details: stored.showDetails })
    // A token the device replaced is of no further use to the server.
    if (stored.token && stored.token !== token) await deps.unregister(stored.token).catch(() => {})
    keep({ token })
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    /**
     * After sign-in, at launch and when the workspace changes. Renews the
     * registration of a user who opted in earlier. Never prompts.
     */
    sync: () => run(async () => {
      if (!(await available())) return show("unavailable")
      if (!stored.enabled) return show("off")
      if (await deps.checkPermission() !== "granted") return show("denied")
      await registerDevice()
      show("on")
    }),

    /** The explicit opt-in: the only path to the permission prompt. */
    enable: () => run(async () => {
      if (!(await available())) return show("unavailable")
      show("working")
      if (await deps.requestPermission() !== "granted") {
        keep({ enabled: false })
        return show("denied")
      }
      await registerDevice()
      keep({ enabled: true })
      show("on")
    }),

    disable: () => run(async () => {
      if (state.status === "unavailable") return
      show("working")
      const token = stored.token
      keep({ enabled: false, token: undefined })
      // Without the device token nothing arrives even if the server could not be told.
      if (token) await deps.unregister(token).catch(() => {})
      await deps.dropDeviceToken().catch(() => {})
      show("off")
    }),

    /** Change what is sent. Applied to the server at once when notifications are on. */
    update: (change: { events?: PushEvent[]; showDetails?: boolean }) => run(async () => {
      const before = { events: stored.events, showDetails: stored.showDetails }
      keep({
        ...(change.events && { events: PUSH_EVENTS.filter(event => change.events!.includes(event)) }),
        ...(change.showDetails !== undefined && { showDetails: change.showDetails })
      })
      if (state.status !== "on") return show(state.status, state.error)
      try { await registerDevice() } catch (reason) {
        keep(before)
        return show("failed", message(reason))
      }
      show("on")
    }),

    /**
     * Sign-out: this device stops receiving for the account. The choice itself
     * is kept, so signing in again on this device resumes without a new prompt.
     * `reachable` is false when the session has already ended on the server.
     */
    signOut: (reachable = true) => run(async () => {
      const token = stored.token
      if (!token) return
      keep({ token: undefined })
      if (reachable) await deps.unregister(token).catch(() => {})
      await deps.dropDeviceToken().catch(() => {})
      show(state.status === "unavailable" ? "unavailable" : "off")
    })
  }
}

export type PushController = ReturnType<typeof createPushController>
