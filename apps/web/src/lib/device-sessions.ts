// The signed-in user's devices: GET /auth/sessions and the revoke routes.

export interface DeviceSession {
  id: string
  device_label: string
  platform: "web" | "desktop" | "ios" | "android" | "unknown"
  auth_method: "pwd" | "sso" | "pairing"
  workspace_id: string | null
  created_at: string
  last_used_at: string
  expires_at: string
  current: boolean
}

const PLATFORM_NAMES: Record<DeviceSession["platform"], string> = {
  web: "Web browser", desktop: "Desktop app", ios: "iPhone or iPad", android: "Android device", unknown: "Unknown device"
}

/** What to call a device in the list: its own label, or the kind of client. */
export function deviceName(session: Pick<DeviceSession, "device_label" | "platform">): string {
  return session.device_label.trim() || PLATFORM_NAMES[session.platform] || PLATFORM_NAMES.unknown
}

const METHOD_NAMES: Record<DeviceSession["auth_method"], string> = {
  pwd: "Password", sso: "Single sign-on", pairing: "Paired from another device"
}

export function signInMethod(session: Pick<DeviceSession, "auth_method">): string {
  return METHOD_NAMES[session.auth_method] ?? "Password"
}

/** "just now", "5 minutes ago", "3 days ago"; a date once it is more than a month back. */
export function lastActive(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return "unknown"
  const minutes = Math.floor((now - then) / 60_000)
  // The server records a use at most every five minutes.
  if (minutes < 6) return "just now"
  if (minutes < 60) return `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  if (days < 31) return days === 1 ? "yesterday" : `${days} days ago`
  return new Date(then).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

function isSession(value: unknown): value is DeviceSession {
  const v = value as Partial<DeviceSession> | null
  return !!v && typeof v.id === "string" && typeof v.device_label === "string" && typeof v.platform === "string" &&
    typeof v.last_used_at === "string" && typeof v.created_at === "string" && typeof v.current === "boolean"
}

export async function listDeviceSessions(signal?: AbortSignal): Promise<DeviceSession[]> {
  const res = await fetch("/auth/sessions", { signal })
  if (!res.ok) throw new Error(`Could not load your devices (HTTP ${res.status}).`)
  const body = (await res.json()) as { sessions?: unknown }
  if (!Array.isArray(body.sessions)) throw new Error("This server did not return a devices list.")
  return body.sessions.filter(isSession)
}

/** Ends that device's session. Already ended (404) counts as done. */
export async function revokeDeviceSession(id: string): Promise<void> {
  const res = await fetch(`/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" })
  if (!res.ok && res.status !== 404) throw new Error(`Could not sign that device out (HTTP ${res.status}).`)
}

/** Ends every other session; resolves to how many were ended. */
export async function revokeOtherDeviceSessions(): Promise<number> {
  const res = await fetch("/auth/sessions/revoke-others", { method: "POST" })
  if (!res.ok) throw new Error(`Could not sign the other devices out (HTTP ${res.status}).`)
  const body = (await res.json()) as { revoked?: unknown }
  return typeof body.revoked === "number" ? body.revoked : 0
}
