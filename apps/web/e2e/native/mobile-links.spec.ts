import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { startBackend, USER, type Backend } from "./backend"

/**
 * Links and notification taps in the bundle the phone apps ship. Chromium
 * stands in for the webview and this file stands in for the native shell: it
 * provides the bridge Capacitor's plugins call on a device (PluginHeaders,
 * nativePromise, nativeCallback), so the App, push and secure-storage plugins
 * take the paths they take on Android, and a test can deliver what the operating system would: the URL
 * the app was launched with, `appUrlOpen`, the permission prompt's answer, a
 * device token, a tapped notification. What it cannot show is the operating
 * system routing a link to the app, or a notification arriving; see
 * apps/native/README.md.
 */

const SHELL = "e2e.shell"
const TOKEN = "fcm-token-1"

interface Shell { launchUrl: string; permission: string; answer: string; firebase: boolean; retainedTap: unknown }
type ShellWindow = Window & { __deliver(plugin: string, event: string, data: unknown): void }

let backend: Backend
let other: Backend
test.beforeEach(async ({ context }) => {
  backend = await startBackend(undefined, undefined, ["android"])
  other = await startBackend()
  await context.addInitScript(([key, token]) => {
    const state = (): Shell => ({
      launchUrl: "", permission: "prompt", answer: "granted", firebase: true, retainedTap: null,
      ...JSON.parse(localStorage.getItem(key) ?? "{}")
    })
    const update = (change: Partial<Shell>) => localStorage.setItem(key, JSON.stringify({ ...state(), ...change }))
    const log = (call: string) => sessionStorage.setItem(key, JSON.stringify([...JSON.parse(sessionStorage.getItem(key) ?? "[]"), call]))
    const listeners = new Map<string, Map<string, (data: unknown) => void>>()
    let serial = 0
    const deliver = (plugin: string, event: string, data: unknown) => {
      for (const callback of listeners.get(`${plugin}.${event}`)?.values() ?? []) callback(data)
    }
    const methods = (...names: string[]) => [{ name: "addListener" }, ...["removeListener", ...names].map(name => ({ name, rtype: "promise" }))]
    Object.assign(window, {
      __deliver: deliver,
      CapacitorCustomPlatform: { name: "android", plugins: {} },
      Capacitor: {
        PluginHeaders: [
          { name: "App", methods: methods("getLaunchUrl") },
          { name: "PushNotifications", methods: methods("register", "unregister", "checkPermissions", "requestPermissions", "createChannel") },
          { name: "PushSupport", methods: methods("status") },
          // On Android the secure-storage plugin calls its native half: here, the Keystore is localStorage.
          { name: "SecureStorage", methods: methods("internalGetItem", "internalSetItem", "internalRemoveItem") }
        ],
        nativeCallback(plugin: string, _method: string, options: { eventName: string }, callback: (data: unknown) => void) {
          const id = `listener-${++serial}`
          const name = `${plugin}.${options.eventName}`
          listeners.set(name, (listeners.get(name) ?? new Map()).set(id, callback))
          // Like the device, a tap that started the app is held until someone listens for it.
          const tap = state().retainedTap
          if (name === "PushNotifications.pushNotificationActionPerformed" && tap) {
            update({ retainedTap: null })
            setTimeout(() => callback(tap))
          }
          return id
        },
        async nativePromise(plugin: string, method: string, options?: { eventName: string; callbackId: string; prefixedKey: string; data: string }) {
          if (method === "removeListener") return void listeners.get(`${plugin}.${options!.eventName}`)?.delete(options!.callbackId)
          if (plugin === "SecureStorage") {
            const entry = `${key}.keystore:${options!.prefixedKey}`
            if (method === "internalGetItem") return { data: localStorage.getItem(entry) }
            if (method === "internalSetItem") return void localStorage.setItem(entry, options!.data)
            const success = localStorage.getItem(entry) !== null
            localStorage.removeItem(entry)
            return { success }
          }
          log(`${plugin}.${method}`)
          switch (`${plugin}.${method}`) {
            case "App.getLaunchUrl": return { url: state().launchUrl }
            case "PushSupport.status": return { configured: state().firebase }
            case "PushNotifications.checkPermissions": return { receive: state().permission }
            case "PushNotifications.requestPermissions": update({ permission: state().answer }); return { receive: state().permission }
            case "PushNotifications.register": setTimeout(() => deliver("PushNotifications", "registration", { value: token })); return
            default: return
          }
        }
      }
    })
    try { localStorage.setItem("theme", "light") } catch { /* about:blank has no storage */ }
  }, [SHELL, TOKEN])
  await context.route(
    url => !["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http"),
    route => route.abort("blockedbyclient")
  )
  await context.routeWebSocket(/.*/, ws => ws.close())
})
test.afterEach(async () => { await Promise.all([backend.stop(), other.stop()]) })

const link = (server: string, path: string) => `opengtm://open?server=${encodeURIComponent(server)}&path=${encodeURIComponent(path)}`
const shellCalls = (page: Page) => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[], SHELL)
const setShell = (page: Page, change: Partial<Shell>) => page.evaluate(([key, value]) =>
  localStorage.setItem(key as string, JSON.stringify({ ...JSON.parse(localStorage.getItem(key as string) ?? "{}"), ...(value as object) })), [SHELL, change] as const)
/** The operating system hands the running app a link. */
const openUrl = (page: Page, url: string) => page.evaluate(value => (window as unknown as ShellWindow).__deliver("App", "appUrlOpen", { url: value }), url)
const tapNotification = (page: Page, data: Record<string, string>) => page.evaluate(value =>
  (window as unknown as ShellWindow).__deliver("PushNotifications", "pushNotificationActionPerformed", { actionId: "tap", notification: { id: "m1", data: value } }), data)

async function signIn(page: Page) {
  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
}

async function connect(page: Page, server = backend) {
  await page.goto("/")
  await page.getByLabel("Connect to a server").fill(server.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
}

async function connectAndSignIn(page: Page) {
  await connect(page)
  await signIn(page)
  await expect(page).toHaveURL(/\/overview$/)
}

/** The OS ends the app and starts it again, optionally from a link or a notification tap. */
async function relaunch(context: BrowserContext, page: Page, start: Partial<Shell> = {}) {
  await setShell(page, { launchUrl: "", retainedTap: null, ...start })
  await page.close()
  const next = await context.newPage()
  await next.goto("/")
  return next
}

test("a link for the connected server opens its screen while the app is running", async ({ page }) => {
  await connectAndSignIn(page)
  const mark = backend.seen.length
  await openUrl(page, link(backend.origin, "/agents/42"))
  await expect(page).toHaveURL(/\/agents\/42$/)
  await expect(page.locator("#main-content")).toBeVisible()
  // The same session: no new sign-in, and the app was not reloaded into a connection.
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)
  expect(backend.since(mark, "GET", "/auth/setup/status")).toHaveLength(0)

  await openUrl(page, link(backend.origin, "/outreach?draft=3f2b6c1e-9a4d-4c55-8a0e-1d2f3a4b5c6d"))
  await expect(page).toHaveURL(/\/outreach\?draft=3f2b6c1e-9a4d-4c55-8a0e-1d2f3a4b5c6d$/)
})

test("a link that starts the app opens its screen once the stored session is restored", async ({ page, context }) => {
  await connectAndSignIn(page)
  const mark = backend.seen.length
  const launched = await relaunch(context, page, { launchUrl: link(backend.origin, "/agents/42") })
  await expect(launched).toHaveURL(/\/agents\/42$/)
  await expect(launched.locator("#main-content")).toBeVisible()
  expect(backend.since(mark, "POST", "/auth/token")).toHaveLength(0)

  // The launch link is reported for as long as the app runs: it is not followed again.
  await launched.goto("/notifications")
  await expect(launched.locator("#main-content")).toBeVisible()
  await launched.waitForTimeout(500)
  await expect(launched).toHaveURL(/\/notifications$/)
})

test("signed out, a link goes through sign-in and then to its screen", async ({ page, context }) => {
  await connect(page)
  await openUrl(page, link(backend.origin, "/agents/42"))
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await signIn(page)
  await expect(page).toHaveURL(/\/agents\/42$/)

  // The same when the link starts the app on a server it is signed out of.
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await page.getByRole("button", { name: /admin/i }).last().click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  const launched = await relaunch(context, page, { launchUrl: link(backend.origin, "/outreach?draft=d-1") })
  await expect(launched.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await signIn(launched)
  await expect(launched).toHaveURL(/\/outreach\?draft=d-1$/)
})

test("a link for another server asks first, and opens it only when the user agrees", async ({ page }) => {
  await connectAndSignIn(page)
  await page.goto("/agents")
  await expect(page.locator("#main-content")).toBeVisible()
  const session = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes("yupcha_token")).map(([, value]) => value).join())

  await openUrl(page, link(other.origin, "/agents/7"))
  const dialog = page.getByRole("dialog", { name: "Open this server?" })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(other.origin)
  await expect(dialog).toContainText("has not connected to it before")
  // Nothing has been sent to the other server, and nothing changed here.
  expect(other.seen).toHaveLength(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/agents$/)
  expect(other.seen).toHaveLength(0)

  await openUrl(page, link(other.origin, "/agents/7"))
  await page.getByRole("dialog", { name: "Open this server?" }).getByRole("button", { name: "Open server" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect(page.getByText(other.origin)).toBeVisible()
  await signIn(page)
  await expect(page).toHaveURL(/\/agents\/7$/)

  // The other server never saw the first server's session, which is still stored.
  const tokens = new Set(backend.seen.map(request => request.authorization).filter(Boolean))
  expect(other.seen.some(request => request.authorization && tokens.has(request.authorization))).toBe(false)
  expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes("yupcha_token")).map(([, value]) => value).join())).toContain(session)
})

test("with no server open, a link that starts the app asks before connecting", async ({ page }) => {
  await page.goto("/")
  await setShell(page, { launchUrl: link(backend.origin, "/agents/42") })
  await page.reload()
  // The prompt is modal, over the screen for choosing a server.
  const dialog = page.getByRole("dialog", { name: "Open this server?" })
  await expect(dialog).toContainText(backend.origin)
  await expect(page.locator("#gtm-server")).toBeAttached()
  expect(backend.seen).toHaveLength(0)
  await dialog.getByRole("button", { name: "Open server" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await signIn(page)
  await expect(page).toHaveURL(/\/agents\/42$/)
})

test("a link reaches allow-listed screens only and carries nothing a screen would act on", async ({ page }) => {
  await connectAndSignIn(page)
  await page.goto("/agents")
  await expect(page.locator("#main-content")).toBeVisible()
  const mark = backend.seen.length

  // Not OpenGTM links: ignored.
  for (const url of ["opengtm://send?server=" + encodeURIComponent(backend.origin), "javascript:alert(1)", "opengtm://open?path=/settings", "https://user:pw@127.0.0.1/agents"]) {
    await openUrl(page, url)
  }
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/agents$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)

  // The draft creator reads ?company= from the address: a link cannot open it.
  await openUrl(page, link(backend.origin, "/outreach?company=c1&workspace=ws-1&draft=d-1"))
  await expect(page).toHaveURL(/\/outreach\?draft=d-1$/)
  // A screen that is not on the list opens the server's home instead.
  await openUrl(page, link(backend.origin, "/settings?tab=governance"))
  await expect(page).toHaveURL(/\/overview$/)
  await openUrl(page, link(backend.origin, "/api/jobs/42/cancel"))
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(/\/overview$/)
  // Following links only read: nothing was written to the server.
  expect(backend.seen.slice(mark).filter(request => !["GET", "OPTIONS"].includes(request.method) && !/^\/api\/(events\/ticket|workspaces\/switch)$/.test(request.path))).toEqual([])
})

test("notifications are asked for only on opt-in, registered for this server and account, and removed at sign-out", async ({ page, context }) => {
  await connectAndSignIn(page)
  await page.goto("/settings?tab=notifications")
  const toggle = page.getByRole("switch", { name: "Notify this phone" })
  await expect(toggle).toBeVisible()
  // Before the user opts in: no prompt, no token, nothing registered.
  expect((await shellCalls(page)).filter(call => /requestPermissions|register|checkPermissions/.test(call))).toEqual([])
  expect(backend.devices.size).toBe(0)

  await toggle.click()
  await expect(toggle).toBeChecked()
  expect(await shellCalls(page)).toEqual(expect.arrayContaining(["PushNotifications.requestPermissions", "PushNotifications.register"]))
  expect([...backend.devices.values()]).toEqual([{
    platform: "android", token: TOKEN, origin: backend.origin,
    events: ["run.completed", "run.failed", "draft.review"], show_details: false
  }])

  // Details on the lock screen are a separate, explicit choice.
  await page.getByRole("switch", { name: /Show details in notifications/ }).click()
  await expect.poll(() => backend.devices.get(TOKEN)?.show_details).toBe(true)

  // A tapped notification opens its screen through the same checks as a link.
  await tapNotification(page, { event: "run.failed", server: backend.origin, path: "/agents/42" })
  await expect(page).toHaveURL(/\/agents\/42$/)
  await tapNotification(page, { event: "run.failed", server: backend.origin, path: "/api/jobs/42/cancel" })
  await tapNotification(page, { event: "run.failed", server: other.origin, path: "/agents/9" })
  await expect(page.getByRole("dialog", { name: "Open this server?" })).toContainText(other.origin)
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()
  await expect(page).toHaveURL(/\/agents\/42$/)

  // The app was closed; a tap starts it and opens the screen, and the registration is renewed without a prompt.
  const mark = backend.seen.length
  const launched = await relaunch(context, page, {
    retainedTap: { actionId: "tap", notification: { id: "m2", data: { event: "draft.review", server: backend.origin, path: "/outreach?draft=d-1" } } }
  })
  await expect(launched).toHaveURL(/\/outreach\?draft=d-1$/)
  await expect.poll(() => backend.since(mark, "PUT", "/api/push/devices").length).toBeGreaterThan(0)
  expect(await shellCalls(launched)).not.toContain("PushNotifications.requestPermissions")

  // Signing out removes this device from the server and invalidates its token.
  await launched.getByRole("button", { name: "Toggle Sidebar" }).first().click()
  await launched.getByRole("button", { name: /admin/i }).last().click()
  await launched.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(launched.getByRole("heading", { name: "Sign in" })).toBeVisible()
  expect(backend.devices.size).toBe(0)
  expect(backend.seen.filter(request => request.path === "/api/push/devices/unregister").every(request => request.status === 200)).toBe(true)
  expect(await shellCalls(launched)).toContain("PushNotifications.unregister")
})

test("a refused permission leaves notifications off", async ({ page }) => {
  await connectAndSignIn(page)
  await setShell(page, { answer: "denied" })
  await page.goto("/settings?tab=notifications")
  const toggle = page.getByRole("switch", { name: "Notify this phone" })
  await toggle.click()
  await expect(page.getByRole("alert").filter({ hasText: "turned off for OpenGTM" })).toBeVisible()
  await expect(toggle).not.toBeChecked()
  expect(backend.devices.size).toBe(0)
  expect(await shellCalls(page)).not.toContain("PushNotifications.register")
})

for (const [name, prepare] of [
  ["a server without push credentials", async () => { await backend.stop(); backend = await startBackend() }],
  ["an app built without a Firebase project", async (page: Page) => { await page.goto("/"); await setShell(page, { firebase: false }) }]
] as const) {
  test(`${name} offers no notification settings and never touches the push plugin`, async ({ page }) => {
    await prepare(page)
    await connectAndSignIn(page)
    await page.goto("/settings?tab=notifications")
    await expect(page.getByRole("tab", { name: "AI Providers" })).toBeVisible()
    await page.waitForTimeout(500)
    await expect(page.getByRole("tab", { name: "Notifications" })).toHaveCount(0)
    await expect(page.getByRole("switch", { name: "Notify this phone" })).toHaveCount(0)
    expect((await shellCalls(page)).filter(call => /PushNotifications\.(register|unregister|requestPermissions|checkPermissions|createChannel)/.test(call))).toEqual([])
    expect(backend.seen.filter(request => request.path.startsWith("/api/push/devices"))).toEqual([])
  })
}
