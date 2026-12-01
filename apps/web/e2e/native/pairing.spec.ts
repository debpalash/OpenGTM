import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { runAxe } from "../a11y/helpers"
import { startBackend, USER, type Backend } from "./backend"
import { connect, connectAndSignIn, installShell, openUrl, relaunch, setShell, shellCalls, signIn, TOKEN } from "./shell"

/**
 * Pairing the phone with a signed-in computer, in the bundle the phone apps
 * ship and the native shell of shell.ts. The computer is either the stand-in
 * server's own calls, or (last test) the Settings → Devices panel in a second
 * browser. A scanned QR code reaches the app as an `opengtm://pair` link; the
 * camera app and Android handing that link over are not exercised here.
 */

const STORE = "e2e.shell.keystore:capacitor-storage_"
// What an Android System WebView sends; the app reads the phone model from it.
const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36"

const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"

test.use({ userAgent: PIXEL })

let backend: Backend
let other: Backend
test.beforeEach(async ({ context }) => {
  backend = await startBackend(undefined, undefined, ["android"])
  other = await startBackend()
  await installShell(context)
})
test.afterEach(async () => { await Promise.all([backend.stop(), other.stop()]) })

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Pair with a computer" })
const pairLink = (server: string, code: string) => `opengtm://pair?${new URLSearchParams({ server, code })}`

/** A computer signed in to `server`, showing a pairing code. */
async function computer(server: Backend) {
  const { session, access_token: token } = server.signInElsewhere("Chrome on Windows", "web")
  const shown = await server.showCode(token)
  return {
    session, code: shown.code,
    look: () => server.pairing(token, shown.id),
    decide: (action: "approve" | "deny") => server.pairing(token, shown.id, action)
  }
}

const storedSession = (page: Page, server: Backend) => page.evaluate(([prefix, origin]) => {
  const raw = localStorage.getItem(`${prefix}yupcha_token:${origin}`)
  return raw === null ? null : JSON.parse(JSON.parse(raw)) as { token: string; refresh?: string }
}, [STORE, server.origin])

async function enter(page: Page, server: string, code: string) {
  const dialog = dialogOf(page)
  await dialog.getByLabel("Server address").fill(server)
  await dialog.getByLabel("Pairing code").fill(code)
  await dialog.getByRole("button", { name: "Pair this phone" }).click()
}

/** The phone shows its number; the computer sees the same one and approves. */
async function approve(page: Page, desk: Awaited<ReturnType<typeof computer>>) {
  const shown = page.getByTestId("pairing-verification")
  await expect(shown).toHaveText(/^\d{3} \d{3}$/)
  const claimed = await desk.look()
  expect(claimed).toMatchObject({ status: "claimed", device_label: "Pixel 9", platform: "android" })
  expect((await shown.innerText()).replace(" ", "")).toBe(claimed.verification_code)
  await desk.decide("approve")
}

async function expectNoSeriousViolations(page: Page, what: string) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${what} is wider than the phone`).toBeLessThanOrEqual(0)
  const serious = (await runAxe(page)).filter(v => v.impact === "serious" || v.impact === "critical")
  expect(serious, `serious accessibility violations on ${what}`).toEqual([])
}

test("from the connection screen: a typed code signs the phone in once the computer approves", async ({ page, context }, testInfo) => {
  const desk = await computer(backend)
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  await expectNoSeriousViolations(page, "the pairing form")
  // Typed as shown on the computer, in any case.
  await enter(page, `${backend.origin}/`, desk.code.match(/.{4}/g)!.join("-").toLowerCase())

  await expect(page.getByTestId("pairing-verification")).toBeVisible()
  await expectNoSeriousViolations(page, "the verification step")
  await testInfo.attach("verification.png", { body: await page.screenshot(), contentType: "image/png" })
  // Nothing is issued while the computer has not approved.
  await expect.poll(() => backend.since(0, "POST", "/auth/pairing/redeem").length).toBeGreaterThan(1)
  expect(await storedSession(page, backend)).toBeNull()

  await approve(page, desk)
  await expect(page.locator("#main-content")).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  // No password was involved, and the phone holds a session of its own.
  expect(backend.since(0, "POST", "/auth/token")).toHaveLength(0)
  expect(backend.sessions().map(s => [s.auth_method, s.platform])).toEqual([["pwd", "web"], ["pairing", "android"]])
  expect(await storedSession(page, backend)).toMatchObject({ refresh: expect.any(String) })
  // The phone's calls carried no credentials.
  expect(backend.seen.filter(r => /pairing\/(claim|redeem)$/.test(r.path)).every(r => r.authorization === null)).toBe(true)

  await page.goto("/settings?tab=devices")
  const own = page.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem").filter({ hasText: "This device" })
  await expect(own).toContainText("Pixel 9")
  await expect(own).toContainText("Paired from another device")

  // The OS ends the app: it reopens signed in with the paired session.
  const reopened = await relaunch(context, page)
  await expect(reopened.locator("#main-content")).toBeVisible()
  expect(backend.since(0, "POST", "/auth/token")).toHaveLength(0)
})

test("a scanned link sends nothing until the user has seen the server address and agreed", async ({ page, context }, testInfo) => {
  const desk = await computer(backend)
  await page.goto("/")
  const mark = backend.seen.length
  // The camera app opens OpenGTM with the link.
  const launched = await relaunch(context, page, { launchUrl: pairLink(backend.origin, desk.code) })
  const dialog = dialogOf(launched)
  await expect(dialog.getByTestId("pairing-server")).toHaveText(backend.origin)
  await expect(dialog).toContainText("Nothing has been sent to it yet")
  await expect(dialog.getByRole("textbox")).toHaveCount(0)
  await expectNoSeriousViolations(launched, "the confirmation")
  await testInfo.attach("confirm.png", { body: await launched.screenshot(), contentType: "image/png" })
  await launched.waitForTimeout(500)
  expect(backend.seen.slice(mark)).toEqual([])
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()
  expect(backend.seen.slice(mark)).toEqual([])
  expect((await desk.look()).status).toBe("pending")

  // A newer code, with the app running. iOS goes on to report it as the link the app was launched with.
  const next = await computer(backend)
  await setShell(launched, { launchUrl: pairLink(backend.origin, next.code) })
  await openUrl(launched, pairLink(backend.origin, next.code))
  await dialog.getByRole("button", { name: "Pair this phone" }).click()
  await approve(launched, next)
  await expect(launched.locator("#main-content")).toBeVisible()
  // The page reloaded into the server; the link is not followed a second time.
  await launched.waitForTimeout(500)
  await expect(dialogOf(launched)).toHaveCount(0)
  expect(backend.since(mark, "POST", "/auth/pairing/claim")).toHaveLength(1)
})

test("from the sign-in screen the server is filled in", async ({ page }) => {
  await connect(page, backend)
  const desk = await computer(backend)
  await page.getByRole("button", { name: "Pair with a computer" }).click()
  await expect(dialogOf(page).getByLabel("Server address")).toHaveValue(backend.origin)
  await dialogOf(page).getByLabel("Pairing code").fill(desk.code)
  await dialogOf(page).getByRole("button", { name: "Pair this phone" }).click()
  await approve(page, desk)
  await expect(page.locator("#main-content")).toBeVisible()
  await expect(page).toHaveURL(/\/overview$/)
})

test("a declined, spent, expired or mistyped code is explained and signs nothing in", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  const dialog = dialogOf(page)
  const alert = dialog.getByRole("alert")

  await enter(page, "http://gtm.example.org", "ABCD-0123-JKMN")
  await expect(alert).toContainText("starting with https://")
  await enter(page, backend.origin, "ABCD")
  await expect(alert).toContainText("12-character code")
  expect(backend.seen).toEqual([])
  await enter(page, backend.origin, "ABCD-0123-JKMN")
  await expect(alert).toContainText("That code is not valid")

  const declined = await computer(backend)
  await enter(page, backend.origin, declined.code)
  await expect(page.getByTestId("pairing-verification")).toBeVisible()
  await declined.decide("deny")
  await expect(alert).toContainText("Pairing was declined on the computer")

  await enter(page, backend.origin, declined.code)
  await expect(alert).toContainText("already used")

  const stale = await computer(backend)
  backend.advance(6 * 60_000)
  await enter(page, backend.origin, stale.code)
  await expect(alert).toContainText("expired")
  expect(backend.sessions().filter(s => s.platform === "android")).toEqual([])
  expect(await storedSession(page, backend)).toBeNull()
})

test("a computer signed out before the phone collects its session grants nothing", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  const desk = await computer(backend)
  await enter(page, backend.origin, desk.code)
  await expect(page.getByTestId("pairing-verification")).toBeVisible()
  // The phone loses the server while the computer approves and is then signed out.
  const redeem = `${backend.origin}/auth/pairing/redeem`
  await page.route(redeem, route => route.abort("internetdisconnected"))
  await desk.decide("approve")
  backend.revokeSession(desk.session.id)
  await page.unroute(redeem)
  await expect(dialogOf(page).getByRole("alert")).toContainText("declined")
  expect(backend.sessions().filter(s => s.platform === "android")).toEqual([])
  expect(await storedSession(page, backend)).toBeNull()
})

test("cancelling on the phone stops asking for the session", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  const desk = await computer(backend)
  await enter(page, backend.origin, desk.code)
  await expect.poll(() => backend.since(0, "POST", "/auth/pairing/redeem").length).toBeGreaterThan(0)
  await dialogOf(page).getByRole("button", { name: "Cancel" }).click()
  await expect(dialogOf(page)).toHaveCount(0)
  await desk.decide("approve")
  const mark = backend.seen.length
  await page.waitForTimeout(2500)
  expect(backend.since(mark, "POST", "/auth/pairing/redeem")).toEqual([])
  expect(backend.sessions().filter(s => s.platform === "android")).toEqual([])
})

test("a link for the server the phone is signed in to is refused", async ({ page }) => {
  await connectAndSignIn(page, backend)
  const desk = await computer(backend)
  const before = await storedSession(page, backend)
  const mark = backend.seen.length
  await openUrl(page, pairLink(backend.origin, desk.code))
  const dialog = dialogOf(page)
  await expect(dialog.getByRole("alert")).toContainText("already signed in")
  await expect(dialog.getByRole("button", { name: "Pair this phone" })).toBeDisabled()
  expect(backend.since(mark, "POST", "/auth/pairing/claim")).toHaveLength(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  expect(await storedSession(page, backend)).toEqual(before)
  await expect(page.locator("#main-content")).toBeVisible()
})

test("a link for another server says what will be left, and replaces a session kept for that server", async ({ page }) => {
  // The phone signed in to the other server once, then followed a link back to this one: both sessions are kept.
  await connectAndSignIn(page, other)
  const kept = other.sessions()[0]
  await openUrl(page, `opengtm://open?server=${encodeURIComponent(backend.origin)}&path=%2Foverview`)
  await page.getByRole("dialog", { name: "Open this server?" }).getByRole("button", { name: "Open server" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await signIn(page)
  expect(await storedSession(page, other)).not.toBeNull()
  const own = await storedSession(page, backend)

  const desk = await computer(other)
  await openUrl(page, pairLink(other.origin, desk.code))
  const dialog = dialogOf(page)
  await expect(dialog).toContainText(`This phone will leave ${backend.origin}`)
  await dialog.getByRole("button", { name: "Pair this phone" }).click()
  await approve(page, desk)
  await expect(page.locator("#main-content")).toBeVisible()
  await expect.poll(() => kept.revoked).toBe(true)
  expect(other.sessions().filter(s => !s.revoked).map(s => s.auth_method)).toEqual(["pwd", "pairing"])
  // The session on the server the phone left is untouched.
  expect(await storedSession(page, backend)).toEqual(own)
  expect(backend.sessions().filter(s => s.platform === "android").map(s => s.revoked)).toEqual([false])
})

test("only the pairing scheme with a usable address opens the pairing screen", async ({ page }) => {
  await connectAndSignIn(page, backend)
  const code = "ABCD0123JKMN"
  for (const url of [
    pairLink("http://gtm.example.org", code), pairLink("https://user:pw@gtm.example.org", code),
    pairLink("https://gtm.example.org/path", code), pairLink("https://gtm.example.org", "short"),
    `https://links.example.net/pair?server=https%3A%2F%2Fgtm.example.org&code=${code}`
  ]) await openUrl(page, url)
  await page.waitForTimeout(300)
  await expect(dialogOf(page)).toHaveCount(0)
})

/** The computer revokes the paired phone; it behaves as any signed-out device, notifications included. */
test("a paired phone signed out from the computer loses its session and its notifications", async ({ page }) => {
  const desk = await computer(backend)
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  await enter(page, backend.origin, desk.code)
  await approve(page, desk)
  await expect(page.locator("#main-content")).toBeVisible()
  await page.goto("/settings?tab=notifications")
  await page.getByRole("switch", { name: "Notify this phone" }).click()
  await expect.poll(() => backend.devices.has(TOKEN)).toBe(true)

  backend.revokeSession(backend.sessions().find(s => s.auth_method === "pairing")!.id)
  // The app is still running: its next screen asks the server and is refused.
  await openUrl(page, `opengtm://open?server=${encodeURIComponent(backend.origin)}&path=%2Fagents`)
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Your session on this device ended" })).toBeVisible()
  await expect.poll(() => storedSession(page, backend)).toBeNull()
  await expect.poll(async () => (await shellCalls(page)).includes("PushNotifications.unregister")).toBe(true)
  expect(desk.session.revoked).toBe(false)
})

test("signing out a paired phone ends its session and removes its notifications", async ({ page }) => {
  const desk = await computer(backend)
  await page.goto("/")
  await page.getByRole("button", { name: /Pair with a computer/ }).click()
  await enter(page, backend.origin, desk.code)
  await approve(page, desk)
  await expect(page.locator("#main-content")).toBeVisible()
  await page.goto("/settings?tab=notifications")
  await page.getByRole("switch", { name: "Notify this phone" }).click()
  await expect.poll(() => backend.devices.has(TOKEN)).toBe(true)

  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await page.getByRole("button", { name: /admin/i }).last().click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect.poll(() => backend.devices.size).toBe(0)
  expect(backend.sessions().find(s => s.auth_method === "pairing")!.revoked).toBe(true)
  expect(await storedSession(page, backend)).toBeNull()
})

/**
 * Both screens together: the Settings → Devices panel in a second browser shows
 * the code and approves. The panel offers a code only for an address a phone
 * could use, so both reach the stand-in server as https://gtm.example.test.
 */
test("the computer's panel and the phone pair end to end", async ({ browser, context }, testInfo) => {
  const SERVER = "https://gtm.example.test"
  const proxy = async (target: BrowserContext) => target.route(`${SERVER}/**`, async route => {
    const url = route.request().url().replace(SERVER, backend.origin)
    // The live-update stream never ends, and a routed response is delivered whole.
    if (new URL(url).pathname === "/api/events") return route.abort("blockedbyclient")
    await route.fulfill({ response: await route.fetch({ url }) })
  })
  const desktop = await browser.newContext({
    baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 900 }, userAgent: DESKTOP, reducedMotion: "reduce", serviceWorkers: "block"
  })
  try {
    await installShell(desktop)
    await proxy(desktop)
    await proxy(context)
    const screen = await desktop.newPage()
    await screen.goto("/")
    await screen.getByLabel("Connect to a server").fill(SERVER)
    await screen.getByRole("button", { name: "Connect", exact: true }).click()
    await signIn(screen)
    await screen.goto("/settings?tab=devices")
    await screen.getByRole("button", { name: "Pair a phone" }).click()
    await expect(screen.getByTestId("pair-address")).toHaveText(SERVER)
    await expect(screen.getByRole("img", { name: "Pairing QR code" })).toBeVisible()
    await expect(screen.getByText("Scan this code with your phone’s camera")).toBeVisible()
    const code = await screen.getByTestId("pair-code").innerText()

    const phone = await context.newPage()
    await phone.goto("/")
    await phone.getByRole("button", { name: /Pair with a computer/ }).click()
    await enter(phone, SERVER, code)
    const digits = await phone.getByTestId("pairing-verification").innerText()
    await expect(screen.getByTestId("pair-verification")).toHaveText(digits)
    await expect(screen.getByRole("group", { name: "Approve this device" })).toContainText(`Pixel 9`)
    await expect(screen.getByRole("group", { name: "Approve this device" })).toContainText(USER.username)
    await screen.getByRole("button", { name: "Approve" }).click()

    await expect(phone.locator("#main-content")).toBeVisible()
    await expect(screen.getByRole("status").filter({ hasText: "Pixel 9 is signed in" })).toBeVisible()
    await expect(screen.getByRole("list", { name: "Signed-in devices" }).getByRole("listitem").filter({ hasText: "Pixel 9" }))
      .toContainText("Paired from another device")
  } finally { await desktop.close() }
})
