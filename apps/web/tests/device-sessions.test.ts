import { afterEach, expect, test } from "bun:test"
import { deviceFields, deviceModel, devicePlatform } from "../src/lib/device"
import {
  deviceName, lastActive, listDeviceSessions, revokeDeviceSession, revokeOtherDeviceSessions, signInMethod,
  type DeviceSession
} from "../src/lib/device-sessions"
import { onSessionEnded, sessionEnded, takeSessionEndNotice } from "../src/lib/session-end"

// The devices list in settings, how a client names itself at sign-in, and the
// hook that lets features remove what they keep on a device when its session ends.

const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36"
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"

const session = (over: Partial<DeviceSession> = {}): DeviceSession => ({
  id: "s1", device_label: "Pixel 9", platform: "android", auth_method: "pwd", workspace_id: null,
  created_at: "2026-11-01T10:00:00Z", last_used_at: "2026-11-30T10:00:00Z", expires_at: "2026-12-14T10:00:00Z", current: false, ...over
})

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

function serve(respond: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; method: string }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, method: init?.method ?? "GET" })
    return respond(url, init)
  }) as typeof fetch
  return calls
}

test("a phone model is read from the webview User-Agent", () => {
  expect(deviceModel(PIXEL)).toBe("Pixel 9")
  expect(deviceModel("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36")).toBe("SM-S921B")
  expect(deviceModel(IPHONE)).toBe("iPhone")
  expect(deviceModel("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15")).toBe("iPad")
})

test("a User-Agent that hides the model yields no label", () => {
  // Chrome's reduced User-Agent reports every Android device as "K".
  expect(deviceModel("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36")).toBeUndefined()
  expect(deviceModel(CHROME)).toBeUndefined()
  expect(deviceModel("")).toBeUndefined()
})

test("the browser build is a web client, or a desktop one inside the desktop shell", () => {
  expect(devicePlatform(CHROME, {})).toBe("web")
  expect(devicePlatform(CHROME, { openGTMDesktop: {} })).toBe("desktop")
  // A phone's browser is still a web client: only the app is "ios" or "android".
  expect(devicePlatform(PIXEL, {})).toBe("web")
  expect(deviceFields(PIXEL, {})).toEqual({ device_platform: "web" })
  expect(deviceFields(CHROME, { openGTMDesktop: {} })).toEqual({ device_platform: "desktop" })
})

test("a device is called by its label, or by its kind when it sent none", () => {
  expect(deviceName(session())).toBe("Pixel 9")
  expect(deviceName(session({ device_label: "  " }))).toBe("Android device")
  expect(deviceName(session({ device_label: "", platform: "web" }))).toBe("Web browser")
  expect(deviceName(session({ device_label: "", platform: "desktop" }))).toBe("Desktop app")
  expect(deviceName(session({ device_label: "", platform: "ios" }))).toBe("iPhone or iPad")
  expect(deviceName({ device_label: "", platform: "something-new" as DeviceSession["platform"] })).toBe("Unknown device")
  expect(signInMethod(session({ auth_method: "sso" }))).toBe("Single sign-on")
  expect(signInMethod(session({ auth_method: "pairing" }))).toBe("Paired from another device")
})

test("last activity is relative and never finer than the server records it", () => {
  const now = Date.parse("2026-11-30T12:00:00Z")
  const ago = (ms: number) => lastActive(new Date(now - ms).toISOString(), now)
  expect(ago(0)).toBe("just now")
  expect(ago(5 * 60_000)).toBe("just now")
  expect(ago(12 * 60_000)).toBe("12 minutes ago")
  expect(ago(60 * 60_000)).toBe("1 hour ago")
  expect(ago(5 * 3600_000)).toBe("5 hours ago")
  expect(ago(26 * 3600_000)).toBe("yesterday")
  expect(ago(9 * 86400_000)).toBe("9 days ago")
  expect(ago(90 * 86400_000)).toMatch(/2026/)
  expect(lastActive("not a date", now)).toBe("unknown")
  // A clock that runs behind the server's must not show a negative time.
  expect(ago(-90_000)).toBe("just now")
})

test("the devices list is read from /auth/sessions and malformed entries are dropped", async () => {
  const calls = serve(() => Response.json({ sessions: [session({ current: true }), { id: 7 }, null, session({ id: "s2" })] }))
  const list = await listDeviceSessions()
  expect(list.map(s => s.id)).toEqual(["s1", "s2"])
  expect(calls).toEqual([{ url: "/auth/sessions", method: "GET" }])
})

test("a server without the devices API is reported, not shown as an empty list", async () => {
  serve(() => new Response("Not Found", { status: 404 }))
  await expect(listDeviceSessions()).rejects.toThrow("HTTP 404")
  serve(() => Response.json({ detail: "old server" }))
  await expect(listDeviceSessions()).rejects.toThrow("did not return a devices list")
})

test("revoking a device deletes its session; one that is already gone counts as done", async () => {
  let calls = serve(() => new Response(null, { status: 204 }))
  await revokeDeviceSession("a/b c")
  expect(calls).toEqual([{ url: "/auth/sessions/a%2Fb%20c", method: "DELETE" }])
  serve(() => Response.json({ detail: "Session not found" }, { status: 404 }))
  await revokeDeviceSession("gone")
  serve(() => new Response("", { status: 500 }))
  await expect(revokeDeviceSession("s1")).rejects.toThrow("HTTP 500")
  calls = serve(() => Response.json({ revoked: 3 }))
  expect(await revokeOtherDeviceSessions()).toBe(3)
  expect(calls).toEqual([{ url: "/auth/sessions/revoke-others", method: "POST" }])
  serve(() => new Response("", { status: 401 }))
  await expect(revokeOtherDeviceSessions()).rejects.toThrow("HTTP 401")
})

test("every listener runs when the session ends, and one that fails does not stop the rest", async () => {
  const seen: string[] = []
  const warn = console.warn
  console.warn = () => {}
  const off = [
    onSessionEnded(() => { throw new Error("cache is locked") }),
    onSessionEnded(async end => { await Promise.resolve(); seen.push(`async ${end.reason} ${end.connection}`) }),
    onSessionEnded(end => { seen.push(`sync ${end.reason}`) })
  ]
  try {
    await sessionEnded({ reason: "revoked", connection: "https://gtm.example.org" })
    expect(seen.sort()).toEqual(["async revoked https://gtm.example.org", "sync revoked"])
    off.forEach(stop => stop())
    await sessionEnded({ reason: "signed-out", connection: null })
    expect(seen).toHaveLength(2)
  } finally { console.warn = warn }
})

test("the sign-in page is told once that the server ended the session, and not after a sign-out", async () => {
  const scope = globalThis as unknown as { sessionStorage?: Storage }
  const before = scope.sessionStorage
  const values = new Map<string, string>()
  scope.sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) }
  } as Storage
  try {
    await sessionEnded({ reason: "signed-out", connection: null })
    expect(takeSessionEndNotice()).toBe(false)
    await sessionEnded({ reason: "revoked", connection: null })
    expect(takeSessionEndNotice()).toBe(true)
    expect(takeSessionEndNotice()).toBe(false)
  } finally { scope.sessionStorage = before }
})
