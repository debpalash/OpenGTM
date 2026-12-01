// Mobile counterpart of the desktop `openGTMDesktop.protectSession` bridge.
//
// The desktop shell encrypts the session with the OS keyring and leaves the
// ciphertext in localStorage. iOS and Android keep the session itself in the
// Keychain / Keystore, which can only be read asynchronously, so it is loaded
// once before the first render and served from memory afterwards. Both shells
// hand lib/auth the same `SessionVault`, and the web build has neither.

export interface StoredSession { token: string; refresh?: string; loginId: string }

/** Where a native shell keeps the signed-in session for the current server. */
export interface SessionVault {
  read(): StoredSession | null
  write(session: StoredSession): void
  clear(): void
}

/** The OS credential store. Values are opaque strings. */
export interface SecureStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export interface MobileSession extends SessionVault {
  /** Remember the server to reopen after the OS ends the app. */
  rememberConnection(origin: string): Promise<void>
  /** Remove the remembered server and its session ("Switch server"). */
  forget(): Promise<void>
  /**
   * Store a session for a server other than the one this webview is connected
   * to, under that server's key. Pairing signs a phone in from the connection
   * picker, before any server is open; the session is read when it opens.
   * Rejects when the credential store refuses it.
   */
  storeFor(sessionKey: string, session: StoredSession): Promise<void>
  /** The session stored for a server, connected or not. */
  readFor(sessionKey: string): Promise<StoredSession | null>
  /** Resolves once every queued write has reached the credential store. */
  settled(): Promise<void>
}

export const ACTIVE_CONNECTION = "opengtm.connection"
const READ_TIMEOUT_MS = 4000

function parseSession(raw: string | null): StoredSession | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value.token !== "string" || typeof value.loginId !== "string") return null
    return { token: value.token, loginId: value.loginId, ...(typeof value.refresh === "string" && { refresh: value.refresh }) }
  } catch { return null }
}

// A credential store that cannot answer must not leave the app on a blank screen.
async function readStored(store: SecureStore, key: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      store.get(key),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS) })
    ])
  } catch { return null } finally { clearTimeout(timer) }
}

/** The server this device was last connected to, or null. */
export function savedConnection(store: SecureStore): Promise<string | null> {
  return readStored(store, ACTIVE_CONNECTION)
}

/** Load the session stored under `sessionKey` (one entry per server). */
export async function openMobileSession(store: SecureStore, sessionKey: string): Promise<MobileSession> {
  let session = parseSession(await readStored(store, sessionKey))
  // Writes are applied in call order, so a sign-out is never overtaken by an earlier save.
  let queue: Promise<void> = Promise.resolve()
  const persist = (write: () => Promise<void>) => {
    queue = queue.then(write).catch(() => {
      // The store refused the write: the session still lasts until the app is closed.
      console.warn("OpenGTM could not update the device credential store.")
    })
    return queue
  }
  return {
    read: () => session,
    write(next) {
      session = next
      const raw = JSON.stringify(next)
      void persist(() => store.set(sessionKey, raw))
    },
    clear() {
      session = null
      void persist(() => store.remove(sessionKey))
    },
    rememberConnection: origin => persist(() => store.set(ACTIVE_CONNECTION, origin)),
    storeFor(key, next) {
      const raw = JSON.stringify(next)
      const written = queue.then(() => store.set(key, raw)).then(() => {
        if (key === sessionKey) session = next
      })
      queue = written.catch(() => {})
      return written
    },
    readFor: key => queue.then(async () => parseSession(await readStored(store, key))),
    forget() {
      session = null
      void persist(() => store.remove(sessionKey))
      return persist(() => store.remove(ACTIVE_CONNECTION))
    },
    settled: () => queue
  }
}

/** The Keychain (iOS) or Keystore-encrypted storage (Android); null in a browser or on desktop. */
async function deviceStore(): Promise<SecureStore | null> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true" || window.openGTMDesktop) return null
  const { Capacitor } = await import("@capacitor/core")
  if (!Capacitor.isNativePlatform()) return null
  const { SecureStorage, KeychainAccess } = await import("@aparajita/capacitor-secure-storage")
  // Never iCloud-synced, and not carried to another device by a backup.
  return {
    async get(key) {
      const value = await SecureStorage.get(key, false, false)
      return typeof value === "string" ? value : null
    },
    set: (key, value) => SecureStorage.set(key, value, false, false, KeychainAccess.whenUnlockedThisDeviceOnly),
    async remove(key) { await SecureStorage.remove(key, false) }
  }
}

// Android WebViews before 140 are kept clear of the system bars by the shell,
// which paints the bar area itself: there the inset is 0 and the page is not behind the bar.
function drawsUnderStatusBar(): boolean {
  const probe = document.createElement("div")
  probe.style.cssText = "position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top,0px)"
  document.body.append(probe)
  const inset = parseFloat(getComputedStyle(probe).paddingTop)
  probe.remove()
  return inset > 0
}

/**
 * Light status-bar icons over a dark page and dark icons over a light one,
 * when the page is what shows behind the status bar. Otherwise the system decides.
 */
export async function setSystemBarsDark(dark: boolean): Promise<void> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true") return
  try {
    const { SystemBars, SystemBarsStyle } = await import("@capacitor/core")
    const style = !drawsUnderStatusBar() ? SystemBarsStyle.Default : dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light
    await SystemBars.setStyle({ style })
  } catch { /* Not available on this platform. */ }
}

let current: MobileSession | undefined

/** The mobile session, once `startMobileSession` has loaded it. Undefined on web and desktop. */
export function mobileSession(): MobileSession | undefined {
  return current
}

/**
 * Load the stored session before the app renders. With no connection open in
 * this webview, resolves to the remembered server so the caller can reopen it.
 */
export async function startMobileSession(
  connection: string | null, sessionKey: string, store?: SecureStore | null
): Promise<string | null> {
  current = undefined
  try { store ??= await deviceStore() } catch { store = null }
  if (!store) return null
  current = await openMobileSession(store, sessionKey)
  return connection ? null : savedConnection(store)
}
