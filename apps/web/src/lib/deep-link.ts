// Links that open the phone app at a screen of a particular server.
//
//   opengtm://open?server=https://gtm.example.org&path=/agents/42
//   opengtm://pair?server=https://gtm.example.org&code=<one-time code>
//   https://gtm.example.org/agents/42            (a host compiled into the app)
//   https://<link host>/open?server=...&path=... (a host compiled into the app)
//
// A link is untrusted input: anyone can put one in a message or a web page. An
// `open` link can only name a server and one of the screens below. It never
// carries a credential, never performs an action, and a server other than the
// one the app is connected to is opened only after the user confirms it (see
// decideLink). A `pair` link is what the QR code under Settings -> Devices
// holds: a server and a one-time code. Nothing is sent to that server until the
// user, shown its full address, confirms (see parsePairLink).

import { serverOrigin } from "./native-connection"
import { PAIRING_LINK, parsePairingLink } from "./pairing"

export const LINK_SCHEME = "opengtm:"
const LINK_HOST = "open"
const PAIR_HOST = "pair"
const MAX_LINK_LENGTH = 2048
const ID = /^[A-Za-z0-9_-]{1,64}$/

export interface DeepLink {
  /** Origin of the OpenGTM server the link belongs to. */
  server: string
  /** An allow-listed in-app route. */
  path: string
  /** Workspace on that server, when the link names one. */
  workspace?: string
}

interface Screen { path: RegExp; query?: Record<string, RegExp> }

// Screens a link may open. Each one only displays: opening it sends nothing,
// enrolls nobody and deletes nothing. Query keys not listed here are dropped, so
// a link cannot pre-fill or trigger anything a screen reads from its URL.
const SCREENS: Screen[] = [
  { path: /^\/overview$/ },
  { path: /^\/agents$/ },
  { path: /^\/agents\/[A-Za-z0-9_-]{1,64}$/ },
  { path: /^\/outreach$/, query: { draft: ID } },
  { path: /^\/workbooks\/[A-Za-z0-9_-]{1,64}$/ },
  { path: /^\/signals$/ },
  { path: /^\/notifications$/ }
]

export const HOME_ROUTE = "/overview"

/** The allow-listed form of an in-app route, or null when a link may not open it. */
export function linkRoute(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length > MAX_LINK_LENGTH) return null
  // One leading slash, no scheme-relative or backslash forms, and nothing encoded
  // or dotted in the path that a router could resolve to somewhere else.
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\\\s]/.test(raw)) return null
  const cut = raw.search(/[?#]/)
  const pathname = (cut < 0 ? raw : raw.slice(0, cut)).replace(/\/+$/, "") || "/"
  if (pathname.includes("%") || pathname.split("/").some(part => part === "." || part === "..")) return null
  const screen = SCREENS.find(candidate => candidate.path.test(pathname))
  if (!screen) return null
  let search: URLSearchParams
  try { search = new URL(raw, "https://link.invalid").searchParams } catch { return null }
  const kept = new URLSearchParams()
  for (const [key, pattern] of Object.entries(screen.query ?? {})) {
    const value = search.get(key)
    if (value !== null && pattern.test(value)) kept.set(key, value)
  }
  const query = kept.toString()
  return query ? `${pathname}?${query}` : pathname
}

function origin(raw: string | null): string | null {
  if (!raw) return null
  try { return serverOrigin(raw) } catch { return null }
}

function build(server: string | null, route: string | null, workspace: string | null): DeepLink | null {
  if (!server) return null
  // A link to a screen this app does not open by link still opens its server.
  const link: DeepLink = { server, path: linkRoute(route) ?? HOME_ROUTE }
  if (workspace && ID.test(workspace)) link.workspace = workspace
  return link
}

/** Parse a URL handed to the app by the operating system. Null when it is not an OpenGTM link. */
export function parseDeepLink(raw: string | null | undefined): DeepLink | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_LINK_LENGTH) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.username || url.password) return null
  const named = () => build(origin(url.searchParams.get("server")), url.searchParams.get("path"), url.searchParams.get("workspace"))
  if (url.protocol === LINK_SCHEME) {
    // opengtm://open?...; some platforms report the host as the path.
    const target = url.host || url.pathname.replace(/^\/+/, "")
    return target === LINK_HOST ? named() : null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  // A link host shared by many servers names the server in the query.
  if (url.pathname === `/${LINK_HOST}` && url.searchParams.has("server")) return named()
  // Otherwise the link is a page of the server itself.
  return build(origin(url.origin), url.pathname + url.search, url.searchParams.get("workspace"))
}

/**
 * Parse a pairing link handed to the app by the operating system. Null for
 * anything else. Only the custom scheme carries one: no https link and no
 * notification can start pairing.
 */
export function parsePairLink(raw: string | null | undefined): { server: string; code: string } | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_LINK_LENGTH) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== LINK_SCHEME || url.username || url.password || url.port) return null
  if ((url.host || url.pathname.replace(/^\/+/, "")) !== PAIR_HOST) return null
  return parsePairingLink(PAIRING_LINK + url.search)
}

/** What a tapped notification points at: the same fields, already separated. */
export function notificationLink(data: unknown): DeepLink | null {
  if (!data || typeof data !== "object") return null
  const { server, path, workspace } = data as Record<string, unknown>
  if (typeof server !== "string" || typeof path !== "string") return null
  if (linkRoute(path) === null) return null
  return build(origin(server), path, typeof workspace === "string" ? workspace : null)
}

/** The custom-scheme form of a link, which needs no server-side setup. */
export function formatDeepLink(link: DeepLink): string {
  const query = new URLSearchParams({ server: link.server, path: link.path })
  if (link.workspace) query.set("workspace", link.workspace)
  return `${LINK_SCHEME}//${LINK_HOST}?${query}`
}

export type LinkDecision =
  /** The link is for the connected server: go to the screen. */
  | { action: "open"; link: DeepLink }
  /** The link is for another server: ask before leaving the current one. */
  | { action: "confirm"; link: DeepLink; known: boolean; current: string | null }

/**
 * A link never changes server on its own. `known` says whether this device has
 * connected to the link's server before; it changes the wording, not the rule.
 */
export function decideLink(link: DeepLink, connection: string | null, knownServers: readonly string[]): LinkDecision {
  if (connection !== null && link.server === connection) return { action: "open", link }
  return { action: "confirm", link, known: knownServers.includes(link.server), current: connection }
}

/** A confirmed link waiting for the app to reload into its server. */
export function pendingLinkFor(raw: string | null, connection: string | null): DeepLink | null {
  if (!raw || !connection) return null
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    if (value.server !== connection) return null
    return notificationLink(value)
  } catch { return null }
}
