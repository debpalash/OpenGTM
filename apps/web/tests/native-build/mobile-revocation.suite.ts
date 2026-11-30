import { beforeEach, expect, test } from "bun:test"
import { fakeStore, installMobileShell, jwt, SERVER, serveWith, type FakeStore } from "./mobile-shell"

// How a phone's session ends: the user signs out or leaves the server, or the
// server stops accepting the device because it was revoked somewhere else. Each
// way must leave nothing of the session in the credential store and must tell
// the features that keep data on the device (lib/session-end).

installMobileShell()
const auth = await import("../../src/lib/auth")
const { mobileSession, startMobileSession, ACTIVE_CONNECTION } = await import("../../src/lib/mobile-session")
const { connection } = await import("../../src/lib/native-connection")
const { onSessionEnded, takeSessionEndNotice } = await import("../../src/lib/session-end")
const { deviceFields, devicePlatform } = await import("../../src/lib/device")
const { listDeviceSessions } = await import("../../src/lib/device-sessions")
auth.installFetchInterceptor()

const KEY = `yupcha_token:${SERVER}`
let store: FakeStore
let shownSignIn = 0
let ended: string[]
let requests: { url: string; method: string; authorization: string | null; body: unknown }[]
let assigned: string[]

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

function serve(respond: (url: string) => Response | Promise<Response> = () => json({ ok: true })) {
  serveWith(async (url, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
    requests.push({ url, method: init.method ?? "GET", authorization: new Headers(init.headers).get("Authorization"), body })
    return respond(url)
  })
}

onSessionEnded(end => { ended.push(`${end.reason} ${end.connection}`) })

beforeEach(async () => {
  store = fakeStore({ [ACTIVE_CONNECTION]: SERVER })
  requests = []
  ended = []
  assigned = []
  shownSignIn = 0
  takeSessionEndNotice()
  ;(location as unknown as { assign(url: string): void }).assign = url => { assigned.push(url) }
  serve()
  await startMobileSession(connection, auth.TOKEN_KEY, store)
  auth.onUnauthorized(() => { shownSignIn++ })
})

test("signing out revokes the session on the server with both tokens, then removes it from the device", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  await auth.signOut()
  expect(requests).toEqual([{ url: `${SERVER}/auth/logout`, method: "POST", authorization: `Bearer ${access}`, body: { refresh_token: "refresh-1" } }])
  expect(auth.getToken()).toBeNull()
  await mobileSession()!.settled()
  expect(store.values.has(KEY)).toBe(false)
  expect(ended).toEqual([`signed-out ${SERVER}`])
  // The user chose this: the sign-in page has nothing to explain, and the server stays remembered.
  expect(takeSessionEndNotice()).toBe(false)
  expect(store.values.get(ACTIVE_CONNECTION)).toBe(SERVER)
})

test("signing out with an expired access token still sends the refresh token, which is what the server revokes by", async () => {
  auth.setToken(jwt(-3600), "refresh-1")
  await auth.signOut()
  // No renewal first: a sign-out must not mint new tokens.
  expect(requests.map(r => r.url)).toEqual([`${SERVER}/auth/logout`])
  expect(requests[0].body).toEqual({ refresh_token: "refresh-1" })
})

test("an unreachable server does not keep the device signed in", async () => {
  auth.setToken(jwt(1800), "refresh-1")
  serve(() => { throw new TypeError("Failed to fetch") })
  await auth.signOut()
  expect(auth.getToken()).toBeNull()
  await mobileSession()!.settled()
  expect(store.values.has(KEY)).toBe(false)
  expect(ended).toEqual([`signed-out ${SERVER}`])
  serve(() => json({ detail: "Bad gateway" }, 502))
  auth.setToken(jwt(1800), "refresh-2")
  await auth.signOut()
  expect(auth.getToken()).toBeNull()
})

test("signing out when already signed out makes no request", async () => {
  await auth.signOut()
  expect(requests).toEqual([])
  expect(ended).toEqual([`signed-out ${SERVER}`])
})

test("the tokens are gone from the device before the server is asked", async () => {
  auth.setToken(jwt(1800), "refresh-1")
  let duringRequest: string | null = "unset"
  serve(() => { duringRequest = auth.getToken(); return new Response(null, { status: 204 }) })
  await auth.signOut()
  expect(duringRequest).toBeNull()
})

test("a device revoked elsewhere is signed out at its next request", async () => {
  auth.setToken(jwt(1800), "refresh-1")
  serve(() => json({ detail: "Could not validate credentials" }, 401))
  const response = await fetch("/api/companies")
  expect(response.status).toBe(401)
  expect(auth.getToken()).toBeNull()
  expect(shownSignIn).toBe(1)
  await mobileSession()!.settled()
  expect(store.values.has(KEY)).toBe(false)
  expect(ended).toEqual([`revoked ${SERVER}`])
  expect(takeSessionEndNotice()).toBe(true)
  // It was not this device's choice, so nothing is sent to /auth/logout.
  expect(requests.map(r => r.url)).toEqual([`${SERVER}/api/companies`])
})

test("a device revoked elsewhere while asleep is signed out when it renews on waking", async () => {
  auth.setToken(jwt(-3600), "refresh-1")
  serve(url => url.endsWith("/auth/refresh") ? json({ detail: "Invalid refresh token" }, 401) : json({ ok: true }))
  await expect(auth.renewSessionIfNeeded()).rejects.toThrow("Could not renew the session.")
  expect(auth.getToken()).toBeNull()
  expect(shownSignIn).toBe(1)
  await mobileSession()!.settled()
  expect(store.values.has(KEY)).toBe(false)
  expect(ended).toEqual([`revoked ${SERVER}`])
  expect(takeSessionEndNotice()).toBe(true)
})

test("a failing server is not a revocation", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  serve(() => json({ detail: "Internal Server Error" }, 500))
  await fetch("/api/companies")
  serve(() => json({ detail: "Workspace access denied" }, 403))
  await fetch("/api/companies")
  expect(auth.getToken()).toBe(access)
  expect(ended).toEqual([])
  expect(shownSignIn).toBe(0)
})

test("the devices list is requested with the session's token, and a 401 there ends the session too", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  serve(() => json({ sessions: [] }))
  await listDeviceSessions()
  expect(requests).toEqual([{ url: `${SERVER}/auth/sessions`, method: "GET", authorization: `Bearer ${access}`, body: undefined }])
  serve(() => json({ detail: "Could not validate credentials" }, 401))
  await expect(listDeviceSessions()).rejects.toThrow("HTTP 401")
  expect(ended).toEqual([`revoked ${SERVER}`])
})

test("switching server signs the phone out of it, forgets the server and opens the picker", async () => {
  const access = jwt(1800)
  auth.setToken(access, "refresh-1")
  await auth.leaveServer()
  expect(requests).toEqual([{ url: `${SERVER}/auth/logout`, method: "POST", authorization: `Bearer ${access}`, body: { refresh_token: "refresh-1" } }])
  expect(ended).toEqual([`switched-server ${SERVER}`])
  await mobileSession()!.settled()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.values.size).toBe(0)
  expect(assigned).toEqual(["/connections"])
})

test("the phone app names itself when signing in", () => {
  const pixel = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36"
  expect(deviceFields(pixel, {})).toEqual({ device_platform: "android", device_label: "Pixel 9" })
  expect(deviceFields("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", { Capacitor: { getPlatform: () => "ios" } }))
    .toEqual({ device_platform: "ios", device_label: "iPhone" })
  // An iPad that presents a desktop User-Agent is still an iOS client; it just has no model to offer.
  expect(deviceFields("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", { Capacitor: { getPlatform: () => "ios" } }))
    .toEqual({ device_platform: "ios" })
  // The native bundle inside the desktop shell, and in a plain browser (tests, previews).
  expect(devicePlatform("Mozilla/5.0 (Windows NT 10.0) Electron/38.0.0", { openGTMDesktop: {} })).toBe("desktop")
  expect(devicePlatform("Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0.0.0", { Capacitor: { getPlatform: () => "web" } })).toBe("web")
})
