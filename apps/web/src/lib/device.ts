// How this client describes itself when it signs in, for the user's devices list.
//
// The server names browsers and desktop windows from the User-Agent it already
// receives. A phone's webview User-Agent says little, so a phone sends its model.

export type DevicePlatform = "web" | "desktop" | "ios" | "android"

interface Shell {
  openGTMDesktop?: unknown
  Capacitor?: { getPlatform?: () => string }
}

export function devicePlatform(userAgent: string = navigator.userAgent, shell: Shell = window as Shell): DevicePlatform {
  if (shell.openGTMDesktop) return "desktop"
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true") return "web"
  const native = shell.Capacitor?.getPlatform?.()
  if (native === "ios" || native === "android") return native
  if (/Android/.test(userAgent)) return "android"
  if (/iPhone|iPad|iPod/.test(userAgent)) return "ios"
  return "web"
}

/** The phone or tablet model, when the User-Agent names one. */
export function deviceModel(userAgent: string = navigator.userAgent): string | undefined {
  // "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) ..."
  const android = /Android [^;)]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(userAgent)?.[1]?.trim()
  if (android && android !== "wv" && android !== "K") return android.slice(0, 120)
  return /\b(iPhone|iPad|iPod)\b/.exec(userAgent)?.[1]
}

/** Optional sign-in fields: `device_platform`, and `device_label` on a phone. */
export function deviceFields(userAgent: string = navigator.userAgent, shell: Shell = window as Shell): Record<string, string> {
  const platform = devicePlatform(userAgent, shell)
  const model = platform === "ios" || platform === "android" ? deviceModel(userAgent) : undefined
  return { device_platform: platform, ...(model && { device_label: model }) }
}
