import { expect, type BrowserContext, type Page } from "@playwright/test"
import { USER, type Backend } from "./backend"

/**
 * The native shell the link, notification and pairing specs run the phone
 * bundle in: Chromium stands in for the webview and this file for Android. It
 * provides the bridge Capacitor's plugins call on a device (PluginHeaders,
 * nativePromise, nativeCallback), so the App, push and secure-storage plugins
 * take the paths they take on Android, and a test can deliver what the
 * operating system would: the URL the app was launched with, `appUrlOpen`, the
 * permission prompt's answer, a device token, a tapped notification.
 */

export const SHELL = "e2e.shell"
export const TOKEN = "fcm-token-1"

export interface Shell { launchUrl: string; permission: string; answer: string; firebase: boolean; retainedTap: unknown }
export type ShellWindow = Window & { __deliver(plugin: string, event: string, data: unknown): void }

/** Install the shell in every page of `context`, and keep the browser on this computer. */
export async function installShell(context: BrowserContext) {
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
}

export const link = (server: string, path: string) => `opengtm://open?server=${encodeURIComponent(server)}&path=${encodeURIComponent(path)}`
export const shellCalls = (page: Page) => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[], SHELL)
export const setShell = (page: Page, change: Partial<Shell>) => page.evaluate(([key, value]) =>
  localStorage.setItem(key as string, JSON.stringify({ ...JSON.parse(localStorage.getItem(key as string) ?? "{}"), ...(value as object) })), [SHELL, change] as const)
/** The operating system hands the running app a link. */
export const openUrl = (page: Page, url: string) => page.evaluate(value => (window as unknown as ShellWindow).__deliver("App", "appUrlOpen", { url: value }), url)
export const tapNotification = (page: Page, data: Record<string, string>) => page.evaluate(value =>
  (window as unknown as ShellWindow).__deliver("PushNotifications", "pushNotificationActionPerformed", { actionId: "tap", notification: { id: "m1", data: value } }), data)

export async function signIn(page: Page) {
  await page.getByLabel("Username").fill(USER.username)
  await page.getByLabel("Password", { exact: true }).fill(USER.password)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator("#main-content")).toBeVisible()
}

export async function connect(page: Page, server: Backend) {
  await page.goto("/")
  await page.getByLabel("Connect to a server").fill(server.origin)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
}

export async function connectAndSignIn(page: Page, server: Backend) {
  await connect(page, server)
  await signIn(page)
  await expect(page).toHaveURL(/\/overview$/)
}

/** The OS ends the app and starts it again, optionally from a link or a notification tap. */
export async function relaunch(context: BrowserContext, page: Page, start: Partial<Shell> = {}) {
  await setShell(page, { launchUrl: "", retainedTap: null, ...start })
  await page.close()
  const next = await context.newPage()
  await next.goto("/")
  return next
}
