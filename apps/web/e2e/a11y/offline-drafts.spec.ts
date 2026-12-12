import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { installMocks, runAxe } from "./helpers"

// Offline use of outreach drafts: the phone loses its connection, the edit is
// kept on the device, and on reconnect nothing is written until the user saves
// and has seen any change made in the workspace meanwhile.

const R1 = "2026-11-27T12:00:00+00:00"
const R2 = "2026-11-28T08:30:00+00:00"
const CONFLICT = "This draft changed or is no longer available. Reopen it to review the latest version."
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

interface Step { step_number: number; subject: string; body_html: string; delay_hours: number }

/** A mocked workspace with one draft sequence, and a switch that cuts the page off from it. */
async function workspace(page: Page, context: BrowserContext, options: { deviceCache?: boolean } = {}) {
  await installMocks(page, "light")
  // The desktop and mobile shells keep last-loaded data on the device; the
  // browser build does not unless this switch is set (see lib/offline/index.ts).
  if (options.deviceCache) await page.addInitScript(() => localStorage.setItem("opengtm.offline-reads", "on"))

  const server = {
    sequence: {
      id: "seq-1", workspace_id: "ws-1", name: "Northwind introduction", description: "", status: "draft",
      daily_limit: 5, send_window_start: 9, send_window_end: 17, send_window_tz: "UTC", consent_basis: "opt_in",
      bounce_count: 0, complaint_count: 0, auto_paused: false, created_at: R1, updated_at: R1,
      steps: [
        { step_number: 0, subject: "Introduction", body_html: "<p>Hello {{name}}</p>", delay_hours: 0 },
        { step_number: 1, subject: "Following up", body_html: "<p>Any thoughts?</p>", delay_hours: 72 },
      ] as Step[],
    },
    /** Every PUT the page attempted, accepted or not. */
    puts: [] as { updated_at: string | null; steps: Step[] }[],
    /** Any other write to the outreach API. */
    writes: [] as string[],
    identityChecks: 0,
    /** Runs as a draft PUT arrives, before it is judged: a colleague saving at the same moment. */
    beforePut: null as (() => void) | null,
    colleagueSaves(body: string) {
      server.sequence = {
        ...server.sequence, updated_at: R2,
        steps: [{ ...server.sequence.steps[0], body_html: `<p>${body}</p>` }, server.sequence.steps[1]],
      }
    },
  }
  await page.route("**/api/me/context", (route) => route.fulfill({ json: { role: "admin" } }))
  await page.route("**/auth/me", (route) => { server.identityChecks++; return route.fallback() })
  await page.route("**/api/outreach/sequences", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { sequences: [server.sequence] } }) : route.fallback())
  await page.route("**/api/outreach/sequences/seq-1", (route) => route.fulfill({ json: { ...server.sequence, stats: {} } }))
  await page.route("**/api/outreach/sequences/seq-1/draft", (route) => {
    const body = route.request().postDataJSON()
    server.puts.push(body)
    server.beforePut?.()
    server.beforePut = null
    if (body.updated_at !== server.sequence.updated_at || server.sequence.status !== "draft") {
      return route.fulfill({ status: 409, json: { detail: CONFLICT } })
    }
    server.sequence = { ...server.sequence, steps: body.steps, updated_at: "2026-11-30T10:00:00+00:00" }
    return route.fulfill({ json: { status: "ok", id: "seq-1" } })
  })
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET" && path.startsWith("/api/outreach/") && !path.endsWith("/draft")) server.writes.push(path)
  })

  // The network. While `down`, nothing reaches the API. The app's own files are
  // replayed from what this page already loaded, as a native shell serves its
  // bundle from the device.
  let down = false
  const bundle = new Map<string, { status: number; headers: Record<string, string>; body: Buffer }>()
  await page.route((url) => url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/"),
    (route) => down ? route.abort("internetdisconnected") : route.fallback())
  await page.route((url) => ["127.0.0.1", "localhost"].includes(url.hostname) &&
    !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/auth/"), async (route) => {
    const url = route.request().url()
    if (!down) {
      const response = await route.fetch()
      bundle.set(url, { status: response.status(), headers: response.headers(), body: await response.body() })
      return route.fulfill({ response })
    }
    const kept = bundle.get(url)
    return kept ? route.fulfill(kept) : route.abort("internetdisconnected")
  })
  return {
    server,
    /** No network on the device at all. */
    async offline() { down = true; await context.setOffline(true) },
    /** The device has a network but the workspace server is not on it. */
    unreachable() { down = true },
    async online() { down = false; await context.setOffline(false) },
  }
}

const body = (page: Page) => page.getByLabel("Body", { exact: true }).first()
const editor = (page: Page) => page.getByRole("region", { name: "Edit sequence draft" })
const storedDrafts = (page: Page) => page.evaluate(() =>
  Object.keys(localStorage).filter((key) => key.startsWith("opengtm.outreach-draft:")).length)

async function openSequence(page: Page) {
  await page.getByText("Northwind introduction", { exact: true }).click()
  await expect(page.getByRole("button", { name: "Activate", exact: true })).toBeVisible()
}

async function fitsThePhone(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
}

test("a pending save locks the submitted revision and a failed save keeps it editable", async ({ page, context }) => {
  await workspace(page, context)
  await page.goto("/outreach")
  await openSequence(page)
  await page.getByRole("button", { name: "Edit draft", exact: true }).click()
  await body(page).fill("Preserve this edit")
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/outreach/sequences/seq-1/draft", async route => {
    await pending
    await route.fulfill({ status: 503, json: { detail: "Service unavailable" } })
  })
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  try {
    await expect(body(page)).toBeDisabled()
  } finally {
    release()
  }
  await expect(editor(page).getByRole("alert")).toBeVisible()
  await expect(body(page)).toBeEnabled()
  await expect(body(page)).toHaveValue("Preserve this edit")
  expect(await storedDrafts(page)).toBe(1)
})

for (const device of [{ name: "desktop", use: {} }, { name: "390×844 phone", use: phone }]) {
  test.describe(`offline draft on ${device.name}`, () => {
    test.use(device.use)

    test("an edit made offline survives a reload and a conflicting change is resolved by keeping mine", async ({ page, context }) => {
      const net = await workspace(page, context)
      await page.goto("/outreach")
      await openSequence(page)
      await page.getByRole("button", { name: "Edit draft", exact: true }).click()
      await expect(body(page)).toHaveValue("Hello {{name}}")

      await net.offline()
      const bar = page.locator(".gtm-offline-bar")
      await expect(bar).toContainText("You’re offline.")
      await expect(bar).toContainText(/Showing data last refreshed at \d/)

      await body(page).fill("My offline edit")
      await expect(editor(page).getByRole("status").last()).toContainText("Reconnect to save them to the workspace")
      await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled()
      expect(await storedDrafts(page)).toBe(1)
      if (device.name !== "desktop") await fitsThePhone(page)

      // Sending, enrolling and activating say why they are unavailable.
      await page.getByRole("button", { name: "Close and keep edits", exact: true }).click()
      await expect(page.getByText("Activating, sending and enrolling need a connection.")).toBeVisible()
      for (const name of ["Activate", "Send now", "Pick leads…"]) {
        await expect(page.getByRole("button", { name, exact: true })).toBeDisabled()
      }
      const serious = (await runAxe(page)).filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      expect(serious).toEqual([])

      // A colleague saves the same draft while this device is away.
      net.server.colleagueSaves("Colleague’s edit")

      await net.online()
      await expect(bar).toHaveCount(0)
      await page.reload()
      await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
      await openSequence(page)
      await expect(page.getByRole("status").filter({ hasText: /unsaved edits on this device only/i })).toBeVisible()
      await page.getByRole("button", { name: "Resume editing", exact: true }).click()
      await expect(body(page)).toHaveValue("My offline edit")
      await expect(editor(page)).toContainText("Restored your unsaved edits from this device")

      // Reconnecting looked at the workspace copy; it did not write to it.
      await expect(editor(page)).toContainText("This draft changed in the workspace after you started editing.")
      expect(net.server.puts).toEqual([])
      expect(net.server.writes).toEqual([])

      await page.getByRole("button", { name: "Save changes", exact: true }).click()
      const review = page.getByRole("region", { name: "Review changes before saving" })
      await expect(review.getByRole("region", { name: "Your draft: Initial email" })).toContainText("My offline edit")
      await expect(review.getByRole("region", { name: "Workspace version: Initial email" })).toContainText("Colleague’s edit")
      await expect(review).toContainText("The same in both versions.")
      expect(net.server.puts).toEqual([])
      if (device.name !== "desktop") {
        await fitsThePhone(page)
        for (const button of await review.getByRole("button").all()) {
          const box = (await button.boundingBox())!
          expect(box.height).toBeGreaterThanOrEqual(44)
          expect(box.width).toBeGreaterThan(300)
        }
      }
      const reviewIssues = (await runAxe(page)).filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      expect(reviewIssues).toEqual([])

      await review.getByRole("button", { name: "Save my draft", exact: true }).click()
      await expect(review).toHaveCount(0)
      await expect(page.getByText("My offline edit", { exact: true })).toBeVisible()
      // One write, against the revision that was on screen when the user chose.
      expect(net.server.puts.map((put) => put.updated_at)).toEqual([R2])
      expect(net.server.sequence.steps[0].body_html).toBe("<p>My offline edit</p>")
      expect(await storedDrafts(page)).toBe(0)
    })
  })
}

test.describe("on a 390×844 phone", () => {
  test.use(phone)

  test("a 409 at the moment of saving offers the workspace version and a copy of mine", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    const net = await workspace(page, context)
    await page.goto("/outreach")
    await openSequence(page)
    await page.getByRole("button", { name: "Edit draft", exact: true }).click()

    // The phone is on a network the workspace server is not on.
    net.unreachable()
    await body(page).fill("Text I may want to keep")
    await page.getByRole("button", { name: "Close and keep edits", exact: true }).click()
    const bar = page.locator(".gtm-offline-bar")
    await net.online()
    await page.reload()
    await openSequence(page)
    await page.getByRole("button", { name: "Edit draft", exact: true }).click()
    // "Edit draft" resumes the stored edits rather than starting over them.
    await expect(body(page)).toHaveValue("Text I may want to keep")
    await expect(editor(page)).toContainText("The workspace copy has not changed since you started")
    await expect(bar).toHaveCount(0)

    // The colleague's save lands between this device's check and its write.
    net.server.beforePut = () => net.server.colleagueSaves("Saved a moment earlier")
    await page.getByRole("button", { name: "Save changes", exact: true }).click()
    const review = page.getByRole("region", { name: "Review changes before saving" })
    await expect(review.getByRole("region", { name: "Workspace version: Initial email" })).toContainText("Saved a moment earlier")
    expect(net.server.puts.map((put) => put.updated_at)).toEqual([R1])
    expect(net.server.sequence.steps[0].body_html).toBe("<p>Saved a moment earlier</p>")
    await fitsThePhone(page)

    await review.getByRole("button", { name: "Copy my text", exact: true }).click()
    // Windows clipboards hand back CRLF line endings.
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n")
    expect(copied).toContain("Subject: Introduction\n\nText I may want to keep")

    await review.getByRole("button", { name: "Use workspace version", exact: true }).click()
    await expect(body(page)).toHaveValue("Saved a moment earlier")
    expect(await storedDrafts(page)).toBe(0)
    // Taking theirs wrote nothing.
    expect(net.server.puts).toHaveLength(1)
    expect(net.server.sequence.steps[0].body_html).toBe("<p>Saved a moment earlier</p>")
  })

  test("a server that cannot be reached is reported without calling the device offline", async ({ page, context }) => {
    const net = await workspace(page, context)
    await page.goto("/outreach")
    await expect(page.getByText("Northwind introduction", { exact: true })).toBeVisible()
    net.unreachable()
    await openSequence(page)
    const bar = page.locator(".gtm-offline-bar")
    await expect(bar).toContainText("Can’t reach the server.")
    await expect(bar).toContainText("Showing data last refreshed")
    // The list's copy stands in for the detail that could not be fetched.
    await expect(page.getByRole("button", { name: "Edit draft", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Send now", exact: true })).toBeDisabled()
    await fitsThePhone(page)
    await net.online()
    await bar.getByRole("button", { name: "Try again" }).click()
    await expect(bar).toHaveCount(0)
  })

  test("a shell that starts without a connection reopens its cached workspace, keeps a draft through an app kill, and verifies identity before saving", async ({ page, context }) => {
    const net = await workspace(page, context, { deviceCache: true })
    await page.goto("/outreach")
    await openSequence(page)
    // Backgrounding the app writes the read cache.
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
    await expect.poll(() => cachedScopes(page)).toEqual([JSON.stringify(["http://127.0.0.1:4173", "1", "ws-1"])])

    // Cold start with no network: the bundle is local, the API is not there.
    await net.offline()
    await page.reload()
    const bar = page.locator(".gtm-offline-bar")
    await expect(bar).toContainText("You’re offline.")
    await expect(bar).toContainText("Showing data last refreshed")
    await openSequence(page)
    await page.getByRole("button", { name: "Edit draft", exact: true }).click()
    await body(page).fill("Written on the train")
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled()

    // The app is killed and started again, still offline.
    await page.reload()
    await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
    await openSequence(page)
    await page.getByRole("button", { name: "Resume editing", exact: true }).click()
    await expect(body(page)).toHaveValue("Written on the train")

    // Back online: who is signed in is confirmed with the server, and the draft waits for the user.
    const checksBefore = net.server.identityChecks
    await net.online()
    await expect(bar).toHaveCount(0)
    await expect(editor(page)).toContainText("The workspace copy has not changed since you started")
    expect(net.server.identityChecks).toBeGreaterThan(checksBefore)
    expect(net.server.puts).toEqual([])
    expect(net.server.writes).toEqual([])

    await page.getByRole("button", { name: "Save changes", exact: true }).click()
    await expect(editor(page)).toHaveCount(0)
    expect(net.server.puts.map((put) => put.updated_at)).toEqual([R1])
    expect(net.server.sequence.steps[0].body_html).toBe("<p>Written on the train</p>")
    expect(await storedDrafts(page)).toBe(0)
  })
})

/** Scope keys of the read-cache snapshots in IndexedDB. Call only after the app has opened the database. */
function cachedScopes(page: Page): Promise<string[]> {
  return page.evaluate(() => new Promise<string[]>((resolve) => {
    const open = indexedDB.open("opengtm-offline", 1)
    open.onerror = () => resolve(["<unreadable>"])
    open.onsuccess = () => {
      const keys = open.result.transaction("snapshots").objectStore("snapshots").getAllKeys()
      keys.onsuccess = () => { open.result.close(); resolve(keys.result.map(String)) }
    }
  }))
}

test("signing out asks before removing unsaved drafts, then removes them and the device cache", async ({ page, context }) => {
  const net = await workspace(page, context, { deviceCache: true })
  await page.goto("/outreach")
  await openSequence(page)
  await page.getByRole("button", { name: "Edit draft", exact: true }).click()
  await body(page).fill("Not saved yet")
  await page.getByRole("button", { name: "Close and keep edits", exact: true }).click()
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
  await expect.poll(() => cachedScopes(page)).toHaveLength(1)
  expect(await page.evaluate(() => localStorage.getItem("opengtm.offline-identity"))).toContain("admin")

  const signOut = async () => {
    await page.getByRole("button", { name: /Instance admin/ }).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
  }
  await signOut()
  const dialog = page.getByRole("dialog", { name: "Sign out and remove unsaved drafts?" })
  await expect(dialog).toContainText("1 outreach draft has edits saved only on this device")
  await dialog.getByRole("button", { name: "Stay signed in" }).click()
  expect(await storedDrafts(page)).toBe(1)

  await signOut()
  await dialog.getByRole("button", { name: "Sign out and remove" }).click()
  await expect(page).toHaveURL(/\/login/)
  expect(await storedDrafts(page)).toBe(0)
  expect(await cachedScopes(page)).toEqual([])
  expect(await page.evaluate(() => localStorage.getItem("opengtm.offline-identity"))).toBeNull()
  expect(net.server.puts).toEqual([])
})

test("the browser build keeps drafts on the device but not a copy of workspace data", async ({ page, context }) => {
  await workspace(page, context)
  await page.goto("/outreach")
  await openSequence(page)
  await page.getByRole("button", { name: "Edit draft", exact: true }).click()
  await body(page).fill("Kept across a reload")
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")))
  await page.reload()
  await expect(page.getByText("Unsaved edits", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem("opengtm.offline-identity"))).toBeNull()
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((database) => database.name)))
    .not.toContain("opengtm-offline")
})
