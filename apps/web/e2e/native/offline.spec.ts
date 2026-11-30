import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { startBackend, USER, type Backend } from "./backend"

/**
 * The phone app without a connection, in the bundle the apps ship: the stored
 * server and session (mobile-session.ts) together with the data and drafts kept
 * on the device (lib/offline). Chromium stands in for the webview as in
 * mobile-session.spec.ts. The app's own files are replayed from what the
 * context already loaded, as the shell serves its bundle from the device, while
 * `setOffline` takes the network away from everything else.
 */

const STORE = "capacitor-storage_"
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const AWAY_MS = 31 * MINUTE // longer than the 30 minute access token
const REFRESH_TTL_MS = 14 * DAY // REFRESH_TOKEN_EXPIRE_MINUTES default
const SEQUENCE = {
  id: "seq-1", workspace_id: "ws-1", name: "Northwind introduction", description: "", status: "draft",
  daily_limit: 5, send_window_start: 9, send_window_end: 17, send_window_tz: "UTC", consent_basis: "opt_in",
  bounce_count: 0, complaint_count: 0, auto_paused: false,
  created_at: "2026-11-27T12:00:00+00:00", updated_at: "2026-11-27T12:00:00+00:00",
  steps: [{ step_number: 0, subject: "Introduction", body_html: "<p>Hello {{name}}</p>", delay_hours: 0 }]
}

let backend: Backend
let network: { offline(): Promise<void>; online(): Promise<void> }

test.beforeEach(async ({ context }) => {
  backend = await startBackend(30 * MINUTE, REFRESH_TTL_MS)
  backend.answers.set("/api/outreach/sequences", { sequences: [SEQUENCE] })
  backend.answers.set("/api/outreach/sequences/seq-1", { ...SEQUENCE, stats: {} })
  await context.addInitScript(() => {
    (window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: "e2e", plugins: {} }
    localStorage.setItem("theme", "light")
  })
  await context.route(
    url => !["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http"),
    route => route.abort("blockedbyclient")
  )
  await context.routeWebSocket(/.*/, ws => ws.close())

  // A page Playwright fulfils has no network address of its own, and Chromium
  // then asks before letting it reach a loopback server. The apps' own origin
  // (https://localhost, capacitor://localhost) is not subject to that prompt.
  await context.grantPermissions(["local-network-access"])
  let down = false
  const bundle = new Map<string, { status: number; headers: Record<string, string>; body: Buffer }>()
  const app = new URL(test.info().project.use.baseURL!).host
  await context.route(url => url.host === app, async route => {
    const url = route.request().url()
    try {
      if (!down) {
        const response = await route.fetch()
        const kept = { status: response.status(), headers: response.headers(), body: await response.body() }
        bundle.set(url, kept)
        return await route.fulfill(kept)
      }
      const kept = bundle.get(url)
      return await (kept ? route.fulfill(kept) : route.abort("internetdisconnected"))
    } catch { /* the page that asked has navigated away */ }
  })
  network = {
    async offline() { down = true; await context.setOffline(true) },
    async online() { down = false; await context.setOffline(false) }
  }
})
test.afterEach(async () => { await backend.stop() })

/** What the device holds for the server: credential store, remembered identity, read cache, drafts. */
async function device(page: Page) {
  return page.evaluate(async ([prefix, origin]) => {
    const read = (key: string) => {
      const raw = localStorage.getItem(prefix + key)
      return raw === null ? null : JSON.parse(raw)
    }
    const cache = await new Promise<string[]>(resolve => {
      const open = indexedDB.open("opengtm-offline", 1)
      open.onupgradeneeded = () => { open.result.createObjectStore("snapshots") }
      open.onerror = () => resolve(["<unreadable>"])
      open.onsuccess = () => {
        const keys = open.result.transaction("snapshots").objectStore("snapshots").getAllKeys()
        keys.onsuccess = () => { open.result.close(); resolve(keys.result.map(String)) }
      }
    })
    return {
      connection: read("opengtm.connection") as string | null,
      session: read(`yupcha_token:${origin}`) !== null,
      identity: localStorage.getItem(`opengtm.offline-identity:${origin}`) !== null,
      cache,
      drafts: Object.keys(localStorage).filter(key => key.startsWith("opengtm.outreach-draft:")).length
    }
  }, [STORE, backend.origin])
}

const SCOPE = () => JSON.stringify([backend.origin, "1", "ws-1"])
const bar = (page: Page) => page.locator(".gtm-offline-bar")
const sequence = (page: Page) => page.getByText("Northwind introduction", { exact: true })
const signIn = (page: Page) => page.getByRole("heading", { name: "Sign in" })

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value })
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (value ? "hidden" : "visible") })
    document.dispatchEvent(new Event("visibilitychange"))
  }, hidden)
}

/** Sign in, open Outreach and let the app be backgrounded once, so the device holds its cache. */
async function signedInOnOutreach(page: Page) {
  await page.goto("/")
  await page.getByLabel("Connect to a server").fill(backend.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
  await page.goto("/outreach")
  await expect(sequence(page)).toBeVisible()
  await expect.poll(async () => {
    await setHidden(page, true)
    return (await device(page)).cache
  }).toEqual([SCOPE()])
  await setHidden(page, false)
  expect(await device(page)).toMatchObject({ connection: backend.origin, session: true, identity: true })
}

/** The OS ends the app: the webview and its sessionStorage are gone, what the device stores is not. */
async function relaunch(context: BrowserContext, page: Page, clockAheadMs = 0, path = "/outreach") {
  await page.close()
  const next = await context.newPage()
  if (clockAheadMs) await next.clock.install({ time: Date.now() + clockAheadMs })
  await next.goto(path)
  return next
}

test("the app relaunched with no network opens the last server signed in on cached data, then confirms the session on reconnect", async ({ page, context }, testInfo) => {
  await signedInOnOutreach(page)

  // Killed, and reopened in a tunnel after the access token has expired.
  await network.offline()
  backend.advance(AWAY_MS)
  const mark = backend.seen.length
  const reopened = await relaunch(context, page, AWAY_MS)
  await expect(bar(reopened)).toContainText("You’re offline.")
  await expect(bar(reopened)).toContainText("Showing data last refreshed")
  await expect(sequence(reopened)).toBeVisible()
  await expect(signIn(reopened)).toHaveCount(0)
  await expect(reopened.getByRole("heading", { name: "Open a workspace" })).toHaveCount(0)
  expect(backend.seen.slice(mark), "nothing reached the server").toEqual([])
  // The failed renewal did not cost the stored session.
  expect(await device(reopened)).toMatchObject({ connection: backend.origin, session: true, identity: true, cache: [SCOPE()] })
  await testInfo.attach("offline-cold-start.png", { body: await reopened.screenshot(), contentType: "image/png" })

  // An edit made now is kept on the device and cannot be saved yet.
  await sequence(reopened).click()
  await reopened.getByRole("button", { name: "Edit draft", exact: true }).click()
  await reopened.getByLabel("Body", { exact: true }).first().fill("Written with no signal")
  await expect(reopened.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled()
  await expect.poll(async () => (await device(reopened)).drafts).toBe(1)

  // The network returns: one renewal, then the identity is confirmed.
  await network.online()
  await expect(bar(reopened)).toHaveCount(0)
  await expect.poll(() => backend.since(mark, "GET", "/auth/me").length).toBeGreaterThan(0)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(1)
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)
  expect(backend.seen.slice(mark).filter(r => r.status === 401)).toEqual([])
  // Nothing was written on reconnect, and the draft is still the user's to save.
  expect(backend.seen.slice(mark).filter(r => r.method !== "GET" && r.path.startsWith("/api/outreach"))).toEqual([])
  await expect(reopened.getByLabel("Body", { exact: true }).first()).toHaveValue("Written with no signal")
  await expect(reopened.getByRole("button", { name: "Save changes", exact: true })).toBeEnabled()
})

test("a session ended on the server while the phone was offline shows cached data only until the server answers", async ({ page, context }) => {
  await signedInOnOutreach(page)
  await network.offline()
  backend.revoke()
  const reopened = await relaunch(context, page)
  await expect(bar(reopened)).toContainText("You’re offline.")
  await expect(sequence(reopened)).toBeVisible()

  await network.online()
  await expect(signIn(reopened)).toBeVisible()
  await expect(sequence(reopened)).toHaveCount(0)
  await expect.poll(() => device(reopened)).toMatchObject({ connection: backend.origin, session: false, identity: false, cache: [] })

  // Killed again with no network: the device has nothing left to show.
  await network.offline()
  const again = await relaunch(context, reopened)
  await expect(signIn(again)).toBeVisible()
  await expect(sequence(again)).toHaveCount(0)
})

test("a session past its own expiry opens nothing offline and its cached data is removed", async ({ page, context }) => {
  await signedInOnOutreach(page)
  await network.offline()
  const mark = backend.seen.length
  const reopened = await relaunch(context, page, REFRESH_TTL_MS + MINUTE)
  await expect(signIn(reopened)).toBeVisible()
  await expect(sequence(reopened)).toHaveCount(0)
  await expect.poll(() => device(reopened)).toMatchObject({ connection: backend.origin, session: false, identity: false, cache: [] })
  expect(backend.seen.slice(mark)).toEqual([])
})

test("cached data is not shown offline after a week without the server, and the app signs back in on reconnect", async ({ page, context }) => {
  await signedInOnOutreach(page)
  await network.offline()
  backend.advance(8 * DAY)
  const mark = backend.seen.length
  const reopened = await relaunch(context, page, 8 * DAY)
  await expect(signIn(reopened)).toBeVisible()
  await expect(sequence(reopened)).toHaveCount(0)
  // The session itself is still good for another six days.
  expect((await device(reopened)).session).toBe(true)

  // No password is asked for: the stored session is renewed and confirmed.
  await network.online()
  await expect(sequence(reopened)).toBeVisible()
  await expect(reopened).toHaveURL(/\/outreach$/)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(1)
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)
})

test("returning to the app with no network keeps the screen, then renews and refreshes when the network is back", async ({ page }, testInfo) => {
  await page.clock.install()
  await signedInOnOutreach(page)
  await expect.poll(() => backend.openStreams()).toBe(1)

  // Pocketed, then taken out underground half an hour later.
  await setHidden(page, true)
  await network.offline()
  backend.advance(AWAY_MS)
  await page.clock.fastForward(AWAY_MS)
  const mark = backend.seen.length
  await setHidden(page, false)
  await expect(bar(page)).toContainText("You’re offline.")
  await expect(sequence(page)).toBeVisible()
  await expect(signIn(page)).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(backend.seen.slice(mark), "nothing reached the server").toEqual([])
  expect((await device(page)).session).toBe(true)
  await testInfo.attach("resume-offline.png", { body: await page.screenshot(), contentType: "image/png" })

  // Signal returns while the app is open.
  await network.online()
  await expect(bar(page)).toHaveCount(0)
  await expect.poll(() => backend.since(mark, "GET", "/api/outreach/sequences").length).toBeGreaterThan(0)
  await expect.poll(() => backend.since(mark, "GET", "/api/events").length).toBeGreaterThan(0)
  await expect.poll(() => backend.openStreams()).toBe(1)
  expect(backend.since(mark, "POST", "/auth/refresh")).toHaveLength(1)
  expect(backend.seen.slice(mark).filter(r => r.status === 401)).toEqual([])
  await expect(page).toHaveURL(/\/outreach$/)
  await expect(sequence(page)).toBeVisible()
})

test("returning to the app after the session was ended goes to sign-in once the server answers", async ({ page }) => {
  await page.clock.install()
  await signedInOnOutreach(page)
  await setHidden(page, true)
  await network.offline()
  backend.revoke()
  backend.advance(AWAY_MS)
  await page.clock.fastForward(AWAY_MS)
  await setHidden(page, false)
  await expect(bar(page)).toContainText("You’re offline.")
  await expect(sequence(page)).toBeVisible()

  await network.online()
  await expect(signIn(page)).toBeVisible()
  await expect.poll(() => device(page)).toMatchObject({ session: false, identity: false, cache: [] })
})

test("switching server on a phone asks about unsaved drafts, then removes what the device kept", async ({ page }) => {
  await signedInOnOutreach(page)
  await sequence(page).click()
  await page.getByRole("button", { name: "Edit draft", exact: true }).click()
  await page.getByLabel("Body", { exact: true }).first().fill("Not saved yet")
  await page.getByRole("button", { name: "Close and keep edits", exact: true }).click()
  await expect.poll(async () => (await device(page)).drafts).toBe(1)

  const switchServer = async () => {
    await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
    await page.getByTitle("Switch workspace").click()
    await page.getByRole("menuitem", { name: "Switch server" }).click()
  }
  await switchServer()
  const dialog = page.getByRole("dialog", { name: "Switch server and remove unsaved drafts?" })
  await expect(dialog).toContainText("1 outreach draft has edits saved only on this device")
  await dialog.getByRole("button", { name: "Stay signed in" }).click()
  await expect(dialog).toHaveCount(0)
  expect(await device(page)).toMatchObject({ connection: backend.origin, session: true, identity: true, cache: [SCOPE()], drafts: 1 })

  await page.keyboard.press("Escape")
  await switchServer()
  await dialog.getByRole("button", { name: "Switch server and remove" }).click()
  await expect(page.getByRole("heading", { name: "Open a workspace" })).toBeVisible()
  expect(await device(page)).toEqual({ connection: null, session: false, identity: false, cache: [], drafts: 0 })
})
