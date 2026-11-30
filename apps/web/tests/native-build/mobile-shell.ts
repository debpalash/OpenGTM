// A mobile native shell for unit tests: the UI built with VITE_OPENGTM_NATIVE,
// connected to SERVER, with an in-memory stand-in for the Keychain / Keystore.
//
// lib/native-connection reads the connection when it is first imported, so call
// installMobileShell() before importing anything from src/lib (use `await import`),
// and run the suite through tests/native-build.test.ts, in a process of its own.

import type { SecureStore } from "../../src/lib/mobile-session"

export const SERVER = "https://gtm.example.org"
export const APP_ORIGIN = "https://localhost"

class MemoryStorage {
  private values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, String(value)) }
  removeItem(key: string) { this.values.delete(key) }
  clear() { this.values.clear() }
}

export interface FakeStore extends SecureStore {
  values: Map<string, string>
  /** Make every later write or removal fail. */
  failWrites: boolean
  log: string[]
}

export function fakeStore(initial: Record<string, string> = {}): FakeStore {
  const values = new Map(Object.entries(initial))
  const store: FakeStore = {
    values, failWrites: false, log: [],
    async get(key) { return values.get(key) ?? null },
    async set(key, value) {
      await Promise.resolve()
      if (store.failWrites) throw new Error("keystore unavailable")
      store.log.push(`set ${key}`)
      values.set(key, value)
    },
    async remove(key) {
      await Promise.resolve()
      if (store.failWrites) throw new Error("keystore unavailable")
      store.log.push(`remove ${key}`)
      values.delete(key)
    }
  }
  return store
}

export type FetchHandler = (url: string, init: RequestInit) => Response | Promise<Response>
let handler: FetchHandler = () => new Response("{}", { status: 200 })

/** Route the requests the app makes to `next`. */
export function serveWith(next: FetchHandler) { handler = next }

let installed = false
export function installMobileShell() {
  if (installed) return
  installed = true
  process.env.VITE_OPENGTM_NATIVE = "true"
  const scope = globalThis as unknown as Record<string, unknown>
  const session = new MemoryStorage()
  session.setItem("opengtm.connection", SERVER)
  scope.sessionStorage = session
  scope.localStorage = new MemoryStorage()
  scope.location = { href: `${APP_ORIGIN}/agents`, origin: APP_ORIGIN, pathname: "/agents", search: "" }
  scope.window = scope
  scope.fetch = (input: RequestInfo | URL, init: RequestInit = {}) =>
    Promise.resolve(handler(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init))
}

/** An unsigned JWT that expires `seconds` from now. */
export function jwt(seconds: number, name = "token"): string {
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return `${part({ alg: "none" })}.${part({ sub: "ada", exp: Math.floor(Date.now() / 1000) + seconds, name })}.x`
}
