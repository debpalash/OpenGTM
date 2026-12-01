// Receives links from the phone's operating system and hands them to the UI.
//
// A link for the connected server becomes a `target` that DeepLinkNavigator
// opens once the user is signed in. A link for any other server becomes a
// `prompt`: nothing happens until the user confirms it, and then the app reloads
// into that server with the target kept in sessionStorage for the next page. A
// pairing link, like the app's own "Pair with a computer" buttons, opens the
// pairing screen, which asks before it contacts anything.

import { decideLink, parseDeepLink, parsePairLink, pendingLinkFor, type DeepLink, type LinkDecision } from "./deep-link"
import { connectTo, connection, savedServers } from "./native-connection"

const PENDING = "opengtm.pending-link"
const LAUNCH = "opengtm.launch-link"
const PAIRED = "opengtm.pair-link"

export type LinkPrompt = Extract<LinkDecision, { action: "confirm" }>
/** What the pairing screen starts with. `fromLink`: another app supplied it, not the user. */
export interface PairingRequest { server: string; code: string; fromLink: boolean }
export interface LinkState { prompt: LinkPrompt | null; target: DeepLink | null; pairing: PairingRequest | null }

let state: LinkState = { prompt: null, target: null, pairing: null }
const listeners = new Set<() => void>()
function set(next: Partial<LinkState>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

export const linkState = () => state
export function subscribeLinks(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Route a link that has already been parsed (a tapped notification, or a URL). */
export function openLink(link: DeepLink | null): void {
  if (!link) return
  const decision = decideLink(link, connection, savedServers())
  if (decision.action === "open") set({ target: link, prompt: null })
  else set({ prompt: decision, pairing: null })
}

export function openLinkUrl(url: string | null | undefined): void {
  const pair = parsePairLink(url)
  if (!pair) return openLink(parseDeepLink(url))
  // The system may report one tap twice: a pairing already on screen is left alone.
  if (state.pairing?.server === pair.server && state.pairing.code === pair.code) return
  openPairing({ ...pair, fromLink: true })
}

/** Show the pairing screen, empty or with what is already known. */
export function openPairing(request: PairingRequest = { server: "", code: "", fromLink: false }): void {
  set({ pairing: request, prompt: null })
}

export function closePairing(): void { set({ pairing: null }) }

export function dismissLinkPrompt(): void { set({ prompt: null }) }
export function clearLinkTarget(link: DeepLink): void {
  if (state.target === link) set({ target: null })
}

/** The user agreed to open the link's server. Reloads the app into it; rejects when it cannot be reached. */
export async function confirmLinkPrompt(): Promise<void> {
  const prompt = state.prompt
  if (!prompt) return
  sessionStorage.setItem(PENDING, JSON.stringify(prompt.link))
  try { await connectTo(prompt.link.server) } catch (reason) {
    sessionStorage.removeItem(PENDING)
    throw reason
  }
}

/** Listen for links. Call once, after the first render. Does nothing on web and desktop. */
export async function watchDeepLinks(): Promise<void> {
  if (import.meta.env.VITE_OPENGTM_NATIVE !== "true" || window.openGTMDesktop) return
  // A link confirmed on the previous page, now that the app has reloaded into its server.
  const pending = pendingLinkFor(sessionStorage.getItem(PENDING), connection)
  sessionStorage.removeItem(PENDING)
  if (pending) set({ target: pending })

  const { Capacitor } = await import("@capacitor/core")
  if (!Capacitor.isNativePlatform()) return
  const { App } = await import("@capacitor/app")
  await App.addListener("appUrlOpen", event => {
    // iOS reports the latest link as the launch link, and pairing reloads the page: it must not start over.
    if (parsePairLink(event.url)) sessionStorage.setItem(PAIRED, event.url)
    openLinkUrl(event.url)
  })
  // The link that started the app. It is reported again after every reload of
  // the page, so it is handled once per launch.
  const launch = (await App.getLaunchUrl().catch(() => undefined))?.url
  if (launch && sessionStorage.getItem(LAUNCH) !== launch && sessionStorage.getItem(PAIRED) !== launch) {
    sessionStorage.setItem(LAUNCH, launch)
    openLinkUrl(launch)
  }
}
