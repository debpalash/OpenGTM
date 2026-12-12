import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { runAxe } from "../a11y/helpers"
import { startBackend, USER, type Backend } from "./backend"

/**
 * The phone app's session, in the bundle the apps ship, against a server on
 * another origin. Chromium stands in for the webview: CapacitorCustomPlatform
 * makes Capacitor report a native platform, and its plugins then use their own
 * browser implementations: secure storage is localStorage under
 * `capacitor-storage_` (which, like the Keychain, outlives the page), and the
 * App plugin raises pause/resume from page visibility. What this cannot show is
 * the real Keychain / Keystore or the OS lifecycle; see apps/native/README.md.
 */

const STORE = "capacitor-storage_"
const AWAY_MS = 31 * 60_000 // longer than the 30 minute access token

let backend: Backend
test.beforeEach(async ({ context }) => {
  backend = await startBackend()
  await context.addInitScript(() => {
    (window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: "e2e", plugins: {} }
    localStorage.setItem("theme", "light")
  })
  // Nothing outside this machine: the launcher's GitHub star counts would make the pages depend on the network.
  await context.route(
    url => !["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http"),
    route => route.abort("blockedbyclient")
  )
  // Realtime sockets have no backend here: accept and immediately close.
  await context.routeWebSocket(/.*/, ws => ws.close())
})
test.afterEach(async () => { await backend.stop() })

/** What the device credential store holds: the remembered server and its session. */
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

async function fitsPhone(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, "page is wider than the phone").toBeLessThanOrEqual(0)
}

async function noSeriousViolations(page: Page, name: string) {
  const serious = (await runAxe(page)).filter(v => v.impact === "serious" || v.impact === "critical")
  expect(serious, `serious accessibility violations on ${name}`).toEqual([])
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

/** The OS ends the app: the webview and its sessionStorage are gone, the credential store is not. */
async function relaunch(context: BrowserContext, page: Page, clockAheadMs = 0) {
  await page.close()
  // Advance both clocks only once the old webview can no longer issue requests.
  if (clockAheadMs) backend.advance(clockAheadMs)
  const next = await context.newPage()
  if (clockAheadMs) await next.clock.install({ time: Date.now() + clockAheadMs })
  await next.goto("/")
  return next
}

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value })
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (value ? "hidden" : "visible") })
    document.dispatchEvent(new Event("visibilitychange"))
  }, hidden)
}

test("pick a server and sign in at phone width, then stay signed in after the app is killed", async ({ page, context, baseURL }, testInfo) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await fitsPhone(page)
  await noSeriousViolations(page, "the connection picker")
  await testInfo.attach("connection-picker.png", { body: await page.screenshot(), contentType: "image/png" })

  await page.getByLabel("Connect to a server").fill(backend.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(page.getByText(backend.origin)).toBeVisible()
  await fitsPhone(page)
  await noSeriousViolations(page, "the sign-in page")
  await testInfo.attach("login.png", { body: await page.screenshot(), contentType: "image/png" })

  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
  await expect(page).toHaveURL(/\/overview$/)

  // Every request crossed origins, and the API ones carried the access token.
  expect(new URL(baseURL!).origin).not.toBe(backend.origin)
  expect(new Set(backend.seen.map(r => r.origin))).toEqual(new Set([new URL(baseURL!).origin]))
  const api = backend.seen.filter(r => r.path.startsWith("/api/") && r.path !== "/api/events")
  expect(api.length).toBeGreaterThan(0)
  expect(api.every(r => r.status === 200 && r.authorization?.startsWith("Bearer "))).toBe(true)

  // The refresh token lives in the credential store only.
  await expect.poll(async () => (await stored(page)).session?.refresh).toMatch(/^refresh-/)
  expect(await stored(page)).toMatchObject({ connection: backend.origin, webStorage: [] })

  const mark = backend.seen.length
  const reopened = await relaunch(context, page)
  await expect(reopened.locator("#main-content")).toBeVisible()
  await expect(reopened).toHaveURL(/\/overview$/)
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)
  expect(backend.seen.slice(mark).filter(r => r.status === 401)).toEqual([])
})

test("the app killed while the phone slept past the token lifetime reopens signed in", async ({ page, context }) => {
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()
  const before = (await stored(page)).session!

  // The old page's startup requests may already be in the browser's network
  // queue when the webview closes. Finish them before measuring the relaunch.
  await page.waitForLoadState("networkidle")
  const mark = backend.seen.length
  const reopened = await relaunch(context, page, AWAY_MS)
  await expect(reopened.locator("#main-content")).toBeVisible()
  await expect(reopened).toHaveURL(/\/overview$/)

  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(1)
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)
  expect(backend.seen.slice(mark).filter(r => r.status === 401)).toEqual([])
  // The rotated pair replaced the old one in the store.
  await expect.poll(async () => (await stored(reopened)).session?.refresh).not.toBe(before.refresh)
  expect((await stored(reopened)).session!.token).not.toBe(before.token)
})

test("returning to the app renews the session, reconnects events and refreshes the page", async ({ page }) => {
  await page.clock.install()
  await connectAndSignIn(page)
  await page.goto("/agents")
  await expect(page.locator("#main-content")).toBeVisible()
  await expect.poll(() => backend.openStreams()).toBe(1)
  await expect.poll(() => backend.since(0, "GET", "/api/jobs").length).toBeGreaterThan(0)

  // A glance at another app: nothing to renew, the stream is left alone.
  let mark = backend.seen.length
  await setHidden(page, true)
  await page.clock.fastForward(2_000)
  await setHidden(page, false)
  await page.waitForTimeout(500)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(0)
  expect(backend.since(mark, "GET", "/api/events")).toHaveLength(0)

  // The phone sleeps for longer than the access token lives.
  mark = backend.seen.length
  await setHidden(page, true)
  backend.advance(AWAY_MS)
  await page.clock.fastForward(AWAY_MS)
  await setHidden(page, false)

  await expect.poll(() => backend.since(mark, "GET", "/api/events").length).toBe(1)
  await expect.poll(() => backend.since(mark, "GET", "/api/jobs").length).toBeGreaterThan(0)
  await expect.poll(() => backend.openStreams()).toBe(1)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(1)
  expect(backend.seen.slice(mark).filter(r => r.status === 401)).toEqual([])
  await expect(page).toHaveURL(/\/agents$/)
  await expect(page.locator("#main-content")).toBeVisible()
})

test("a session ended on the server returns to sign-in and leaves nothing stored", async ({ page }) => {
  await page.clock.install()
  await connectAndSignIn(page)
  await setHidden(page, true)
  backend.revoke()
  backend.advance(AWAY_MS)
  await page.clock.fastForward(AWAY_MS)
  await setHidden(page, false)
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect.poll(async () => (await stored(page)).session).toBeNull()
  // Still on the same server: only the session is gone.
  expect((await stored(page)).connection).toBe(backend.origin)
})

test("signing out removes the stored session; switching server also forgets the server", async ({ page, context }) => {
  await connectAndSignIn(page)
  await expect.poll(async () => (await stored(page)).session?.refresh).toBeTruthy()

  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await page.getByRole("button", { name: /admin/i }).last().click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect.poll(async () => (await stored(page)).session).toBeNull()

  // Killed while signed out: the app reopens on the same server's sign-in page.
  let reopened = await relaunch(context, page)
  await expect(reopened.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(reopened.getByText(backend.origin)).toBeVisible()

  // Sign in again, then leave the server.
  await reopened.getByLabel("Username").fill(USER.username)
  await reopened.getByLabel("Password", { exact: true }).fill(USER.password)
  await reopened.getByRole("button", { name: "Sign in" }).click()
  await expect(reopened.locator("#main-content")).toBeVisible()
  await expect.poll(async () => (await stored(reopened)).session?.refresh).toBeTruthy()
  await reopened.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await reopened.getByTitle("Switch workspace").click()
  await reopened.getByRole("menuitem", { name: "Switch server" }).click()
  await expect(reopened.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
  expect(await stored(reopened)).toMatchObject({ connection: null, session: null, webStorage: [] })
  // The server stays in the recent list, but opening it asks for the password again.
  await expect(reopened.getByRole("button", { name: backend.origin })).toBeVisible()

  reopened = await relaunch(context, reopened)
  await expect(reopened.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
})

for (const route of ["/agents", "/outreach"]) {
  test(`${route} at phone width in the native build, inside the safe area`, async ({ page, context }, testInfo) => {
    await connectAndSignIn(page)
    // A notched phone: status bar above, home indicator below.
    const insets = { top: 47, bottom: 34 }
    const cdp = await context.newCDPSession(page)
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets } as never)
    await page.goto(route)
    await expect(page.locator("#main-content")).toBeVisible()
    await expect(page.locator(".gtm-topbar")).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(1600)
    await expect(page.getByText("Unexpected Application Error")).toHaveCount(0)
    await expect(page.getByText(/temporarily unavailable|returned an invalid response|could not be verified/i)).toHaveCount(0)
    await fitsPhone(page)

    const viewport = page.viewportSize()!
    if (route === "/agents") {
      await expect(page.getByRole("combobox", { name: "Task status" })).toBeInViewport()
      await page.getByRole("button", { name: "New", exact: true }).click()
      const field = (await page.getByRole("textbox", { name: "New collection query" }).boundingBox())!
      expect(field.x + field.width).toBeLessThanOrEqual(viewport.width)
      await expect(page.getByRole("button", { name: "Start collection" })).toBeInViewport()
    }
    const box = (await page.locator("#main-content").boundingBox())!
    expect(box.y, "content starts below the status bar").toBeGreaterThanOrEqual(insets.top)
    expect(box.y + box.height, "content ends above the home indicator").toBeLessThanOrEqual(viewport.height - insets.bottom)
    expect((await page.locator(".gtm-topbar").boundingBox())!.y).toBeGreaterThanOrEqual(insets.top)
    await testInfo.attach(`${route.slice(1)}-safe-area.png`, { body: await page.screenshot(), contentType: "image/png" })

    // The navigation drawer reaches the screen edges; what is in it does not.
    await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
    const drawer = page.locator('[data-slot="sidebar"][data-mobile="true"]')
    await expect(drawer).toBeVisible()
    const first = (await drawer.locator('[data-slot="sidebar-header"]').boundingBox())!
    const last = (await drawer.locator('[data-slot="sidebar-footer"]').boundingBox())!
    expect(first.y).toBeGreaterThanOrEqual(insets.top)
    expect(last.y + last.height).toBeLessThanOrEqual(viewport.height - insets.bottom)
    await testInfo.attach(`${route.slice(1)}-drawer-safe-area.png`, { body: await page.screenshot(), contentType: "image/png" })
  })
}

test("the picker and sign-in page keep clear of a notch and home indicator", async ({ page, context }, testInfo) => {
  const insets = { top: 59, bottom: 34 }
  const cdp = await context.newCDPSession(page)
  await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets } as never)
  const viewport = page.viewportSize()!
  const within = async (name: string, selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!
    expect(box.y, `${name} starts below the notch`).toBeGreaterThanOrEqual(insets.top)
    expect(box.y + box.height, `${name} ends above the home indicator`).toBeLessThanOrEqual(Math.max(viewport.height,
      await page.evaluate(() => document.documentElement.scrollHeight)) - insets.bottom)
  }
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
  await within("the brand", ".launcher-brand")
  await within("the workspace panel", ".launcher-workspace")
  await testInfo.attach("connection-picker-safe-area.png", { body: await page.screenshot(), contentType: "image/png" })

  await page.getByLabel("Connect to a server").fill(backend.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await within("the header", ".gtm-login-header")
  await within("the sign-in card", ".gtm-login-card")
  await fitsPhone(page)
  await testInfo.attach("login-safe-area.png", { body: await page.screenshot(), contentType: "image/png" })
})
