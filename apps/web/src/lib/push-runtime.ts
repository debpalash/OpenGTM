// Connects lib/push to the phone (Capacitor's push plugin) and to the server.
// Loaded on the phone apps only; a browser tab and the desktop app get null.

import { notificationLink } from "./deep-link"
import { openLink } from "./deep-link-runtime"
import { connection, profileKey } from "./native-connection"
import { toast } from "./notify"
import { createPushController, parseStoredPush, type PushController, type PushPermission, type PushPlatform } from "./push"
import { queryClient } from "./query-client"

/** Must match the channel the server names in Android messages. */
const CHANNEL = "opengtm-activity"
const TOKEN_TIMEOUT_MS = 20_000
const SIGN_OUT_TIMEOUT_MS = 4_000

// The plugin is a proxy that answers every property, `then` included, so it must
// never be the value an async function returns: hand back the module instead.
const plugin = () => import("@capacitor/push-notifications")

async function platform(): Promise<PushPlatform | null> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true" || window.openGTMDesktop) return null
  const { Capacitor } = await import("@capacitor/core")
  const name = Capacitor.getPlatform()
  return name === "android" || name === "ios" ? name : null
}

async function detail(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { detail?: unknown } | null
  return typeof body?.detail === "string" ? body.detail : `The server answered ${response.status}.`
}

async function deviceToken(): Promise<string> {
  const push = (await plugin()).PushNotifications
  // Android shows nothing without a channel; private keeps the text off a locked screen that hides content.
  await push.createChannel({ id: CHANNEL, name: "Runs and drafts", description: "Finished runs and drafts to review", importance: 3, visibility: 0 }).catch(() => {})
  const handles: { remove(): Promise<void> }[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The phone did not provide a notification token.")), TOKEN_TIMEOUT_MS)
      void (async () => {
        handles.push(await push.addListener("registration", token => resolve(token.value)))
        handles.push(await push.addListener("registrationError", failure => reject(new Error(failure.error || "The phone could not register for notifications."))))
        await push.register()
      })().catch(reject)
    })
  } finally {
    clearTimeout(timer)
    for (const handle of handles) void handle.remove().catch(() => {})
  }
}

async function deviceSupported(name: PushPlatform): Promise<boolean> {
  const { Capacitor, registerPlugin } = await import("@capacitor/core")
  if (!Capacitor.isPluginAvailable("PushNotifications")) return false
  if (name !== "android") return true
  // Asking Firebase for a token in an Android build without a Firebase project
  // ends the app, so the shell reports whether it was built with one.
  if (!Capacitor.isPluginAvailable("PushSupport")) return false
  support ??= registerPlugin<{ status(): Promise<{ configured: boolean }> }>("PushSupport")
  return (await support.status()).configured === true
}
let support: { status(): Promise<{ configured: boolean }> } | undefined

let current: { key: string; controller: PushController } | undefined

/** The controller for the signed-in account on the connected server; null off the phone. */
export async function pushFor(userId: number): Promise<PushController | null> {
  const name = await platform()
  if (!name || !connection) return null
  const key = profileKey(`opengtm.push:${userId}`)
  if (current?.key === key) return current.controller
  const permission = async (ask: boolean): Promise<PushPermission> => {
    const push = (await plugin()).PushNotifications
    const status = (await (ask ? push.requestPermissions() : push.checkPermissions())).receive
    return status === "granted" || status === "denied" ? status : "prompt"
  }
  const controller = createPushController({
    platform: name,
    origin: connection,
    async serverPlatforms() {
      const response = await fetch("/api/push/config")
      if (!response.ok) return []
      const config = await response.json() as { enabled?: unknown; platforms?: unknown }
      return config.enabled === true && Array.isArray(config.platforms) ? config.platforms.filter(item => typeof item === "string") : []
    },
    deviceSupported: () => deviceSupported(name),
    checkPermission: () => permission(false),
    requestPermission: () => permission(true),
    deviceToken,
    dropDeviceToken: async () => { await (await plugin()).PushNotifications.unregister() },
    async register(registration) {
      const response = await fetch("/api/push/devices", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(registration)
      })
      if (!response.ok) throw new Error(await detail(response))
    },
    async unregister(token) {
      const response = await fetch("/api/push/devices/unregister", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS)
      })
      if (!response.ok) throw new Error(await detail(response))
    },
    load: () => parseStoredPush(localStorage.getItem(key)),
    save: value => localStorage.setItem(key, JSON.stringify(value))
  })
  current = { key, controller }
  return controller
}

/**
 * Stop notifications for the account that is signing out. Call while its
 * session still works; pass false when the server has already ended it.
 */
export async function pushSignOut(reachable = true): Promise<void> {
  const controller = current?.controller
  current = undefined
  await controller?.signOut(reachable)
}

/**
 * Open the screen a tapped notification points at, through the same checks as
 * any other link. Call once at launch: a tap that started the app is delivered
 * when the listener is added.
 */
export async function watchPushTaps(): Promise<void> {
  if (!(await platform())) return
  const { Capacitor } = await import("@capacitor/core")
  if (!Capacitor.isPluginAvailable("PushNotifications")) return
  const push = (await plugin()).PushNotifications
  await push.addListener("pushNotificationActionPerformed", action => openLink(notificationLink(action.notification.data)))
  // With the app in front, the system shows nothing: say it in the app and refresh what is on screen.
  await push.addListener("pushNotificationReceived", notification => {
    const link = notificationLink(notification.data)
    toast(notification.body || "There is new activity in this workspace.",
      link ? { action: { label: "Open", onClick: () => openLink(link) } } : undefined)
    void queryClient.invalidateQueries()
  })
}
