// Pairing a phone with a signed-in desktop or browser session.
//
// The signed-in side asks its server for a one-time code and shows it as a QR
// code and as text. The phone scans or types it, the signed-in side approves
// that phone, and the phone collects a session of its own. The QR code carries
// only the server's address and the code; the phone must be able to reach that
// address over HTTPS, exactly as when a server is typed into the picker.
// The server side is apps/backend-go/internal/api/authpairing.go.

import { serverOrigin } from "./native-connection"

export const PAIRING_LINK = "opengtm://pair"
const CODE_LENGTH = 12
// Crockford base32: no I, L, O or U.
const CODE_SYMBOLS = /^[0-9A-HJKMNP-TV-Z]+$/

/** What a person typed, as the code the server knows; null if it cannot be one. */
export function normalizePairingCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1")
  return code.length === CODE_LENGTH && CODE_SYMBOLS.test(code) ? code : null
}

/** XXXX-XXXX-XXXX, as shown under the QR code. */
export function formatPairingCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code
}

/** The text a pairing QR code holds. */
export function pairingLink(server: string, code: string): string {
  return `${PAIRING_LINK}?${new URLSearchParams({ server, code })}`
}

/**
 * Read a scanned pairing QR code. Returns null for anything else: another
 * app's QR code, a server the phone would refuse to connect to (plain HTTP
 * beyond this device, an address with a path or credentials), a malformed code.
 */
export function parsePairingLink(text: string): { server: string; code: string } | null {
  const trimmed = text.trim()
  if (!trimmed.toLowerCase().startsWith(PAIRING_LINK + "?")) return null
  const params = new URLSearchParams(trimmed.slice(PAIRING_LINK.length + 1))
  const code = normalizePairingCode(params.get("code") ?? "")
  if (!code) return null
  try {
    const server = serverOrigin(params.get("server") ?? "")
    return params.get("server") === server ? { server, code } : null
  } catch { return null }
}

export interface Reach {
  /** Where a phone has to be for this address to work. */
  kind: "internet" | "private" | "this-computer" | "not-https"
  /** Whether a phone could connect to it at all. */
  pairable: boolean
  label: string
  detail: string
}

function privateHost(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    // RFC 1918, link-local, and the carrier-grade range VPNs such as Tailscale use.
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
  }
  if (host.startsWith("[")) return /^\[(f[cd]|fe[89ab])/i.test(host) // unique local and link-local IPv6
  return !host.includes(".") || /\.(local|lan|internal|home\.arpa|localdomain|ts\.net)$/i.test(host)
}

/**
 * Where a phone must be to reach `origin`, judged from the address alone. It
 * says what kind of address this is, not whether a particular phone can reach
 * it: the phone checks that itself before pairing.
 */
export function addressReach(origin: string): Reach {
  const url = new URL(origin)
  const host = url.hostname
  if (["localhost", "127.0.0.1", "[::1]"].includes(host) || host.endsWith(".localhost")) {
    return {
      kind: "this-computer", pairable: false, label: "This computer only",
      detail: "This address reaches a server on this computer only. A phone cannot connect to it."
    }
  }
  if (url.protocol !== "https:") {
    return {
      kind: "not-https", pairable: false, label: "Not HTTPS",
      detail: "The phone apps connect over HTTPS only. Open this server through its HTTPS address to pair a phone."
    }
  }
  if (privateHost(host)) {
    return {
      kind: "private", pairable: true, label: "Private network",
      detail: "The phone must be on the same network or VPN as this server, and must trust its certificate."
    }
  }
  return {
    kind: "internet", pairable: true, label: "Internet address",
    detail: "The phone can connect from any network that can reach this address."
  }
}

export type PairingStatus = "pending" | "claimed" | "approved" | "used" | "denied" | "cancelled" | "expired"

/** A challenge as the signed-in session that created it sees it. */
export interface Pairing {
  id: string
  status: PairingStatus
  device_label: string
  platform: string
  /** Present while a phone waits: the person compares it with the phone's screen. */
  verification_code: string | null
  expires_at: string
  poll_interval: number
}

export type PairingFailure = "invalid" | "expired" | "used" | "denied" | "busy" | "unreachable" | "unsupported" | "failed"

export class PairingError extends Error {
  readonly kind: PairingFailure
  constructor(kind: PairingFailure, message: string) {
    super(message)
    this.name = "PairingError"
    this.kind = kind
  }
}

const FAILURES: Record<PairingFailure, string> = {
  invalid: "That code is not valid. Check it against the one on your computer.",
  expired: "That code has expired. Choose New code on your computer and try again.",
  used: "That code was already used. Choose New code on your computer and try again.",
  denied: "Pairing was declined on the computer.",
  busy: "Too many attempts. Wait a minute and try again.",
  unreachable: "Could not reach the server. Check that this phone is on a network that can reach it.",
  unsupported: "This server does not support pairing yet. Sign in with your username and password.",
  failed: "Pairing failed. Try again."
}

function failure(kind: PairingFailure): PairingError { return new PairingError(kind, FAILURES[kind]) }

function fromStatus(status: number): PairingError {
  if (status === 410) return failure("expired")
  if (status === 409) return failure("used")
  if (status === 403) return failure("denied")
  if (status === 429) return failure("busy")
  // An unknown code answers 404, and so does a server from before pairing existed.
  if (status === 404) return failure("invalid")
  if (status === 405) return failure("unsupported")
  return failure("failed")
}

async function ownerCall(path: string, method: "GET" | "POST", signal?: AbortSignal): Promise<Response> {
  let res: Response
  try { res = await fetch(path, { method, signal, cache: "no-store" }) } catch (error) {
    if (signal?.aborted) throw error
    throw failure("unreachable")
  }
  if (res.ok) return res
  // Creating a challenge cannot miss one: a 404 there is a server without the pairing routes.
  if (path === "/auth/pairing" && (res.status === 404 || res.status === 405)) throw failure("unsupported")
  // A challenge this session can no longer see is over.
  throw res.status === 404 ? failure("expired") : fromStatus(res.status)
}

function isPairing(value: unknown): value is Pairing {
  const v = value as Partial<Pairing> | null
  return !!v && typeof v.id === "string" && typeof v.status === "string" && typeof v.expires_at === "string"
}

async function pairingOf(res: Response): Promise<Pairing> {
  const body: unknown = await res.json()
  if (!isPairing(body)) throw failure("failed")
  return { ...body, poll_interval: typeof body.poll_interval === "number" && body.poll_interval > 0 ? body.poll_interval : 2 }
}

/** Ask the server for a code to show. Withdraws the code this session showed before. */
export async function createPairing(): Promise<Pairing & { code: string }> {
  const res = await ownerCall("/auth/pairing", "POST")
  const body = (await res.clone().json()) as { code?: unknown }
  const pairing = await pairingOf(res)
  if (typeof body.code !== "string" || !normalizePairingCode(body.code)) throw failure("failed")
  return { ...pairing, code: body.code }
}

export async function readPairing(id: string, signal?: AbortSignal): Promise<Pairing> {
  return pairingOf(await ownerCall(`/auth/pairing/${encodeURIComponent(id)}`, "GET", signal))
}

export async function approvePairing(id: string): Promise<Pairing> {
  return pairingOf(await ownerCall(`/auth/pairing/${encodeURIComponent(id)}/approve`, "POST"))
}

export async function denyPairing(id: string): Promise<Pairing> {
  return pairingOf(await ownerCall(`/auth/pairing/${encodeURIComponent(id)}/deny`, "POST"))
}

// The phone's side. It has no session yet and may not be connected to any
// server, so these name the server explicitly and send no credentials.

export interface PairingClaim {
  server: string
  claimToken: string
  /** Shown on the phone; the computer shows the same digits before the person approves. */
  verificationCode: string
  expiresAt: number
  pollIntervalMs: number
}

export interface PairedTokens { access_token: string; refresh_token: string }

/** `signal`, or `ms` elapsing, whichever comes first. (AbortSignal.any is newer than the oldest supported webview.) */
function deadline(ms: number, signal?: AbortSignal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms)
  const stop = () => controller.abort(signal?.reason)
  if (signal?.aborted) stop()
  else signal?.addEventListener("abort", stop, { once: true })
  return { signal: controller.signal, clear: () => { clearTimeout(timer); signal?.removeEventListener("abort", stop) } }
}

async function phoneFetch(url: string, init: RequestInit, ms: number, signal?: AbortSignal): Promise<Response> {
  const limit = deadline(ms, signal)
  try {
    return await fetch(url, { ...init, redirect: "error", credentials: "omit", cache: "no-store", signal: limit.signal })
  } catch (error) {
    if (signal?.aborted) throw error
    throw failure("unreachable")
  } finally { limit.clear() }
}

function phoneCall(server: string, path: string, body: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return phoneFetch(serverOrigin(server) + path,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 15_000, signal)
}

/** Check that `server` is an OpenGTM server this phone can reach, before any code is sent to it. */
export async function probeServer(server: string, signal?: AbortSignal): Promise<void> {
  const res = await phoneFetch(serverOrigin(server) + "/auth/setup/status", {}, 10_000, signal)
  const status = res.ok ? await res.json().catch(() => null) as { setup_required?: unknown } | null : null
  if (typeof status?.setup_required !== "boolean") throw failure("unreachable")
}

/** Present the code. The code is spent by this call, whatever happens next. */
export async function claimPairing(server: string, code: string, device: Record<string, string>, signal?: AbortSignal): Promise<PairingClaim> {
  const res = await phoneCall(server, "/auth/pairing/claim", { code, ...device }, signal)
  if (!res.ok) throw fromStatus(res.status)
  const body = (await res.json()) as { claim_token?: unknown; verification_code?: unknown; expires_at?: unknown; poll_interval?: unknown }
  const expiresAt = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN
  if (typeof body.claim_token !== "string" || typeof body.verification_code !== "string" || Number.isNaN(expiresAt)) throw failure("failed")
  return {
    server: serverOrigin(server), claimToken: body.claim_token, verificationCode: body.verification_code, expiresAt,
    pollIntervalMs: (typeof body.poll_interval === "number" && body.poll_interval > 0 ? body.poll_interval : 2) * 1000
  }
}

/** One poll: the tokens once the computer has approved, null while it has not. */
export async function redeemPairing(claim: PairingClaim, signal?: AbortSignal): Promise<PairedTokens | null> {
  const res = await phoneCall(claim.server, "/auth/pairing/redeem", { claim_token: claim.claimToken }, signal)
  if (res.status === 202) return null
  if (!res.ok) throw fromStatus(res.status)
  const body = (await res.json()) as Partial<PairedTokens>
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") throw failure("failed")
  return { access_token: body.access_token, refresh_token: body.refresh_token }
}

export interface WaitOptions {
  signal?: AbortSignal
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
})

/**
 * Poll until the computer approves, declines, or the challenge runs out. A
 * poll that cannot reach the server is retried: a phone drops its connection
 * for a moment more often than a pairing is abandoned.
 */
export async function waitForApproval(claim: PairingClaim, options: WaitOptions = {}): Promise<PairedTokens> {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? sleepFor
  // Approval extends the server's deadline by up to two minutes; allow for that and for clock difference.
  const deadline = Math.max(claim.expiresAt, now()) + 150_000
  for (;;) {
    try {
      const tokens = await redeemPairing(claim, options.signal)
      if (tokens) return tokens
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (!(error instanceof PairingError) || (error.kind !== "unreachable" && error.kind !== "busy")) throw error
    }
    if (now() >= deadline) throw failure("expired")
    await sleep(claim.pollIntervalMs, options.signal)
  }
}
