import { expect, test, type Page } from "@playwright/test"
import { runAxe } from "../a11y/helpers"
import { startBackend, USER, type Backend } from "./backend"

/**
 * Device sessions in the phone app: the phone names itself when it signs in,
 * lists and revokes the user's other devices, tells the server when it signs
 * out, and returns to the sign-in page with nothing stored once another device
 * revokes it. The harness is the one of mobile-session.spec.ts: the shipped
 * native bundle in Chromium, against a stand-in server on another origin.
 */

const STORE = "capacitor-storage_"
const AWAY_MS = 31 * 60_000 // longer than the 30 minute access token
// What an Android System WebView sends; the app reads the phone model from it.
const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36"

test.use({ userAgent: PIXEL })

let backend: Backend
test.beforeEach(async ({ context }) => {
  backend = await startBackend()
  await context.addInitScript(() => {
    (window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: "e2e", plugins: {} }
    localStorage.setItem("theme", "light")
  })
  await context.route(
    url => !["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http"),
    route => route.abort("blockedbyclient")
  )
  await context.routeWebSocket(/.*/, ws => ws.close())
})
test.afterEach(async () => { await backend.stop() })

async function stored(page: Page) {
  return page.evaluate(([prefix, origin]) => {
    const read = (key: string) => {
      const raw = localStorage.getItem(prefix + key)
      return raw === null ? null : JSON.parse(raw)
    }
    const session = read(`yupcha_token:${origin}`)
    return {
      connection: read("opengtm.connection") as string | null,
      session: session === null ? null : JSON.parse(session) as { token: string; refresh?: string },
      webStorage: [...Object.keys(sessionStorage), ...Object.keys(localStorage).filter(key => !key.startsWith(prefix))]
        .filter(key => key.startsWith("yupcha_token"))
    }
  }, [STORE, backend.origin])
}

async function connectAndSignIn(page: Page) {
  await page.goto("/")
  await page.getByLabel("Connect to a server").fill(backend.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
}

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value })
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (value ? "hidden" : "visible") })
    document.dispatchEvent(new Event("visibilitychange"))
  }, hidden)
}

/** The session the phone signed in with. */
function phoneSession() {
  const phone = backend.sessions().find(session => session.platform === "android")
  if (!phone) throw new Error("the phone has no session on the server")
  return phone
}

async function signedOutWithNothingStored(page: Page) {
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect.poll(async () => (await stored(page)).session).toBeNull()
  // Still on the same server: only the session is gone.
  expect(await stored(page)).toMatchObject({ connection: backend.origin, webStorage: [] })
}

test("the phone names itself at sign-in and lists the user's devices at phone width", async ({ page }, testInfo) => {
  await connectAndSignIn(page)
  expect(backend.sessions()).toMatchObject([{ device_label: "Pixel 9", platform: "android", revoked: false }])

  const laptop = backend.signInElsewhere("Chrome on Windows", "web").session
  backend.idle(laptop.id, 3 * 3600_000)
  await page.goto("/settings?tab=devices")
  const list = page.getByRole("list", { name: "Signed-in devices" })
  await expect(list.getByRole("listitem")).toHaveCount(2)
  const own = list.getByRole("listitem").filter({ hasText: "Pixel 9" })
  await expect(own).toContainText("This device")
  await expect(own).toContainText("Active now")
  const other = list.getByRole("listitem").filter({ hasText: "Chrome on Windows" })
  await expect(other).toContainText("Last active 3 hours ago")
  await expect(other).not.toContainText("This device")

  await page.evaluate(() => document.fonts.ready)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, "page is wider than the phone").toBeLessThanOrEqual(0)
  const serious = (await runAxe(page)).filter(v => v.impact === "serious" || v.impact === "critical")
  expect(serious, "serious accessibility violations on the devices list").toEqual([])
  await testInfo.attach("devices.png", { body: await page.screenshot(), contentType: "image/png" })

  // Revoke the laptop from the phone: asked first, then gone from the list and dead on the server.
  await other.getByRole("button", { name: "Sign out Chrome on Windows" }).click()
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"))
  await expect(dialog).toContainText("Sign out Chrome on Windows?")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(backend.sessions().find(s => s.id === laptop.id)!.revoked).toBe(false)
  await other.getByRole("button", { name: "Sign out Chrome on Windows" }).click()
  await dialog.getByRole("button", { name: "Sign out device" }).click()
  await expect(list.getByRole("listitem")).toHaveCount(1)
  expect(backend.sessions().find(s => s.id === laptop.id)!.revoked).toBe(true)
  expect(phoneSession().revoked).toBe(false)
  // With no other device left there is nothing to sign out in bulk.
  await expect(page.getByRole("button", { name: "Sign out all other devices" })).toHaveCount(0)
})

test("sign out all other devices keeps only the phone", async ({ page }) => {
  await connectAndSignIn(page)
  const others = [backend.signInElsewhere("Chrome on Windows", "web"), backend.signInElsewhere("OpenGTM desktop on Windows", "desktop")]
  await page.goto("/settings?tab=devices")
  const list = page.getByRole("list", { name: "Signed-in devices" })
  await expect(list.getByRole("listitem")).toHaveCount(3)
  await page.getByRole("button", { name: "Sign out all other devices" }).click()
  await page.getByRole("button", { name: "Sign out other devices", exact: true }).click()
  await expect(list.getByRole("listitem")).toHaveCount(1)
  await expect(list.getByRole("listitem")).toContainText("Pixel 9")
  expect(others.map(o => backend.sessions().find(s => s.id === o.session.id)!.revoked)).toEqual([true, true])
  expect(phoneSession().revoked).toBe(false)
  await expect(page.locator("#main-content")).toBeVisible()
})

test("revoked elsewhere: the next request returns the phone to sign-in with nothing stored", async ({ page }) => {
  await page.clock.install()
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  const laptop = backend.signInElsewhere("Chrome on Windows", "web").session

  // The laptop's devices list signs the phone out. The phone's access token has not expired.
  backend.revokeSession(phoneSession().id)
  const mark = backend.seen.length
  await setHidden(page, true)
  await page.clock.fastForward(45_000)
  await setHidden(page, false)

  await signedOutWithNothingStored(page)
  await expect(page.getByRole("status").filter({ hasText: "Your session on this device ended" })).toBeVisible()
  // It was found out by an ordinary request, not by a renewal, and the phone did not try to sign itself out.
  expect(backend.seen.slice(mark).some(r => r.status === 401 && r.path.startsWith("/api/"))).toBe(true)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(0)
  expect(backend.since(mark, "POST", "/auth/logout")).toHaveLength(0)
  // The device that revoked it is unaffected.
  expect(backend.sessions().find(s => s.id === laptop.id)!.revoked).toBe(false)

  // Nothing of the old session is used again: signing in starts a new one.
  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
  expect(backend.sessions().filter(s => s.platform === "android").map(s => s.revoked)).toEqual([true, false])
  await expect(page.getByText("Your session on this device ended")).toHaveCount(0)
})

test("revoked elsewhere while asleep: waking past the token lifetime returns to sign-in at the renewal", async ({ page }) => {
  await page.clock.install()
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  await setHidden(page, true)
  // Let requests from sign-in finish before simulating revocation during sleep.
  // Otherwise an in-flight 401 can sign the phone out before it tries to renew.
  await page.waitForLoadState("networkidle")
  backend.revokeSession(phoneSession().id)
  backend.advance(AWAY_MS)
  const mark = backend.seen.length
  await page.clock.fastForward(AWAY_MS)
  await setHidden(page, false)

  await signedOutWithNothingStored(page)
  await expect(page.getByRole("status").filter({ hasText: "Your session on this device ended" })).toBeVisible()
  expect(backend.since(mark, "POST", "/auth/refresh").map(r => r.status)).toEqual([401])
})

test("revoked elsewhere while the app was closed: it reopens on the sign-in page", async ({ page, context }) => {
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  await page.close()
  backend.revokeSession(phoneSession().id)
  const reopened = await context.newPage()
  await reopened.goto("/")
  await signedOutWithNothingStored(reopened)
  await expect(reopened.getByText(backend.origin)).toBeVisible()
})

test("signing out, and switching server, end the session on the server", async ({ page }) => {
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  const first = phoneSession()
  let mark = backend.seen.length
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await page.getByRole("button", { name: /admin/i }).last().click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await signedOutWithNothingStored(page)
  expect(backend.since(mark, "POST", "/auth/logout")).toHaveLength(1)
  expect(first.revoked).toBe(true)
  // The user chose to leave: the sign-in page does not announce an ended session.
  await expect(page.getByText("Your session on this device ended")).toHaveCount(0)

  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  const second = backend.sessions().find(s => !s.revoked)!
  mark = backend.seen.length
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await page.getByTitle("Switch workspace").click()
  await page.getByRole("menuitem", { name: "Switch server" }).click()
  await expect(page.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
  expect(backend.since(mark, "POST", "/auth/logout")).toHaveLength(1)
  expect(second.revoked).toBe(true)
  expect(await stored(page)).toMatchObject({ connection: null, session: null, webStorage: [] })
})

test("signing out of the device from its own row in the list", async ({ page }) => {
  await connectAndSignIn(page)
  await page.goto("/settings?tab=devices")
  const own = page.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem").filter({ hasText: "This device" })
  await own.getByRole("button", { name: "Sign out" }).click()
  await signedOutWithNothingStored(page)
  expect(phoneSession().revoked).toBe(true)
})
