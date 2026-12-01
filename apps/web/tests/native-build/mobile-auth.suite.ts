import { beforeEach, expect, test } from "bun:test"
import { fakeStore, installMobileShell, jwt, SERVER, serveWith, type FakeStore } from "./mobile-shell"

// The signed-in path of the phone app: the UI is served from the app's own
// origin, talks to SERVER, and keeps its session in the device credential store.

installMobileShell()
const auth = await import("../../src/lib/auth")
const { mobileSession, startMobileSession } = await import("../../src/lib/mobile-session")
const { connection, reopenConnection } = await import("../../src/lib/native-connection")
auth.installFetchInterceptor()

const KEY = `yupcha_token:${SERVER}`
let store: FakeStore
let signedOut = 0
let requests: { url: string; authorization: string | null; body: unknown }[]

const stored = () => store.values.has(KEY) ? JSON.parse(store.values.get(KEY)!) : null
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

/** A server that rotates the refresh token on each renewal. */
function serve(refresh: (token: string) => Response | Promise<Response> = token =>
  json({ access_token: jwt(1800, `after-${token}`), refresh_token: `${token}+` })) {
  serveWith(async (url, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
    requests.push({ url, authorization: new Headers(init.headers).get("Authorization"), body })
    if (url === `${SERVER}/auth/refresh`) return refresh(body.refresh_token)
    return json({ ok: true })
  })
}

beforeEach(async () => {
  store = fakeStore()
  requests = []
  signedOut = 0
  serve()
  await startMobileSession(connection, auth.TOKEN_KEY, store)
  auth.onUnauthorized(() => { signedOut++ })
})

test("the session is keyed by the connected server", () => {
  expect(connection).toBe(SERVER)
  expect(auth.TOKEN_KEY).toBe(KEY)
})

test("signing in stores the refresh token in the credential store, not in web storage", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  expect(auth.getToken()).toBe(access)
  await mobileSession()!.settled()
  expect(stored()).toMatchObject({ token: access, refresh: "refresh-1" })
  expect(sessionStorage.getItem(KEY)).toBeNull()
  expect(localStorage.getItem(KEY)).toBeNull()
})

test("a session stored by an earlier launch is signed in at once", async () => {
  const access = jwt(1800)
  store = fakeStore({ [KEY]: JSON.stringify({ token: access, refresh: "refresh-1", loginId: "l" }) })
  await startMobileSession(connection, auth.TOKEN_KEY, store)
  expect(auth.getToken()).toBe(access)
  await fetch("/api/workspaces")
  expect(requests).toEqual([{ url: `${SERVER}/api/workspaces`, authorization: `Bearer ${access}`, body: undefined }])
})

test("an expired access token is renewed before the request and the rotated refresh token is stored", async () => {
  auth.setToken(jwt(-3600), "refresh-1")
  const response = await fetch("/api/companies")
  expect(response.status).toBe(200)
  expect(requests.map(r => r.url)).toEqual([`${SERVER}/auth/refresh`, `${SERVER}/api/companies`])
  expect(requests[0]).toMatchObject({ authorization: null, body: { refresh_token: "refresh-1" } })
  expect(requests[1].authorization).toBe(`Bearer ${auth.getToken()}`)
  await mobileSession()!.settled()
  expect(stored()).toMatchObject({ token: auth.getToken(), refresh: "refresh-1+" })
})

test("requests made together after waking share one renewal", async () => {
  auth.setToken(jwt(-60), "refresh-1")
  await Promise.all([fetch("/api/a"), fetch("/api/b"), fetch("/api/events/ticket", { method: "POST" }), auth.renewSessionIfNeeded()])
  expect(requests.filter(r => r.url.endsWith("/auth/refresh"))).toHaveLength(1)
  const bearer = `Bearer ${auth.getToken()}`
  expect(requests.filter(r => r.url.includes("/api/")).map(r => r.authorization)).toEqual([bearer, bearer, bearer])
})

test("renewIfNeeded leaves a fresh token alone and renews one about to expire", async () => {
  auth.setToken(jwt(1800), "refresh-1")
  await auth.renewSessionIfNeeded()
  expect(requests).toHaveLength(0)
  auth.setToken(jwt(10), "refresh-1")
  await auth.renewSessionIfNeeded()
  expect(requests.map(r => r.url)).toEqual([`${SERVER}/auth/refresh`])
})

test("a rejected refresh token signs the device out and removes the stored session", async () => {
  serve(() => json({ detail: "Invalid refresh token" }, 401))
  auth.setToken(jwt(-60), "refresh-1")
  await expect(fetch("/api/companies")).rejects.toThrow("Could not renew the session.")
  expect(auth.getToken()).toBeNull()
  expect(signedOut).toBe(1)
  await mobileSession()!.settled()
  expect(stored()).toBeNull()
})

test("an unreachable server keeps the session for the next attempt", async () => {
  serve(() => { throw new TypeError("Failed to fetch") })
  const expired = jwt(-60)
  auth.setToken(expired, "refresh-1")
  await expect(auth.renewSessionIfNeeded()).rejects.toThrow("Failed to fetch")
  serve(() => json({ detail: "Bad gateway" }, 502))
  await expect(auth.renewSessionIfNeeded()).rejects.toThrow("Could not renew the session.")
  expect(signedOut).toBe(0)
  expect(auth.getToken()).toBe(expired)
  await mobileSession()!.settled()
  expect(stored()).toMatchObject({ refresh: "refresh-1" })
})

test("a 401 for the current token signs out and removes the stored session", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  serveWith(() => json({ detail: "Could not validate credentials" }, 401))
  await fetch("/api/companies")
  expect(signedOut).toBe(1)
  await mobileSession()!.settled()
  expect(stored()).toBeNull()
})

test("signing out removes the stored session", async () => {
  auth.setToken(jwt(1800), "refresh-1")
  auth.clearToken()
  expect(auth.getToken()).toBeNull()
  await mobileSession()!.settled()
  expect(store.values.size).toBe(0)
})

test("a session without a refresh token is used until it expires", async () => {
  const expired = jwt(-60)
  auth.setToken(expired)
  await auth.renewSessionIfNeeded()
  await fetch("/api/companies")
  expect(requests).toEqual([{ url: `${SERVER}/api/companies`, authorization: `Bearer ${expired}`, body: undefined }])
})

test("a session has lapsed only when its last usable token is past its expiry", () => {
  expect(auth.sessionLapsed()).toBe(false) // signed out: nothing to lapse
  // The access token has expired but the refresh token can still renew it.
  auth.setToken(jwt(-60), jwt(14 * 24 * 3600, "refresh"))
  expect(auth.sessionLapsed()).toBe(false)
  // Both are over: no server needs to be asked.
  auth.setToken(jwt(-3600), jwt(-60, "refresh"))
  expect(auth.sessionLapsed()).toBe(true)
  // No refresh token: the access token decides.
  auth.setToken(jwt(-60))
  expect(auth.sessionLapsed()).toBe(true)
  // A refresh token the device cannot read is left for the server to judge.
  auth.setToken(jwt(-60), "opaque-refresh")
  expect(auth.sessionLapsed()).toBe(false)
})

test("an open connection is never replaced by the remembered one", () => {
  expect(reopenConnection("https://other.example.org")).toBe(false)
  expect(sessionStorage.getItem("opengtm.connection")).toBe(SERVER)
})
