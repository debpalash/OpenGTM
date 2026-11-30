import { afterEach, beforeEach, expect, test } from "bun:test"
import { createResumeHandler, REFRESH_AFTER_AWAY_MS } from "../src/lib/app-resume"
import { onEventStreamFailure, openEventStream, reconnectEventStreams } from "../src/lib/events"

// Returning to the app: renew the session first, then reconnect streams and
// refresh what is on screen.

function setup(options: { signedIn?: boolean; renew?: () => Promise<void>; offline?: boolean } = {}) {
  const calls: string[] = []
  const state = { now: 1_000_000, signedIn: options.signedIn ?? true, reachable: true }
  const handler = createResumeHandler({
    signedIn: () => state.signedIn,
    renew: async () => { calls.push("renew"); await options.renew?.() },
    reconnect: force => { calls.push(force ? "reconnect all" : "reconnect dropped") },
    refetch: () => { calls.push("refetch") },
    ...(options.offline !== undefined && {
      persist: () => { calls.push("persist") },
      reachable: async () => { calls.push("check server"); return state.reachable }
    }),
    now: () => state.now
  })
  if (options.offline) state.reachable = false
  return { calls, state, handler }
}

test("leaving the app writes the read cache, and returning asks the server before renewing", async () => {
  const { calls, state, handler } = setup({ offline: false })
  handler.pause()
  expect(calls).toEqual(["persist"])
  state.now += REFRESH_AFTER_AWAY_MS
  await handler.resume()
  expect(calls).toEqual(["persist", "check server", "renew", "reconnect all", "refetch"])
  // Nothing was owed, so the server answering later does nothing more.
  await handler.reconnected()
  expect(calls).toHaveLength(5)
})

test("returning without a connection waits, then catches up once when the server answers", async () => {
  const { calls, state, handler } = setup({ offline: true })
  handler.pause()
  state.now += REFRESH_AFTER_AWAY_MS
  await handler.resume()
  expect(calls).toEqual(["persist", "check server"])
  // A second glance while still offline does not shorten what is owed.
  handler.pause()
  state.now += 1_000
  await handler.resume()
  expect(calls).toEqual(["persist", "check server", "persist", "check server"])

  calls.length = 0
  state.reachable = true
  await handler.reconnected()
  expect(calls).toEqual(["renew", "reconnect all", "refetch"])
  await handler.reconnected()
  expect(calls).toHaveLength(3)
})

test("a short absence that ended offline only revives streams on reconnect", async () => {
  const { calls, state, handler } = setup({ offline: true })
  handler.pause()
  state.now += 2_000
  await handler.resume()
  calls.length = 0
  await handler.reconnected()
  expect(calls).toEqual(["renew", "reconnect dropped"])
})

test("a connectivity check that throws counts as unreachable", async () => {
  const calls: string[] = []
  const handler = createResumeHandler({
    signedIn: () => true, renew: async () => { calls.push("renew") },
    reconnect: () => { calls.push("reconnect") }, refetch: () => { calls.push("refetch") },
    reachable: async () => { throw new Error("probe failed") }
  })
  await handler.resume()
  expect(calls).toEqual([])
})

test("after a long absence the session is renewed before streams and queries are refreshed", async () => {
  const { calls, state, handler } = setup()
  handler.pause()
  state.now += REFRESH_AFTER_AWAY_MS
  await handler.resume()
  expect(calls).toEqual(["renew", "reconnect all", "refetch"])
})

test("a brief interruption only renews and revives dropped streams", async () => {
  const { calls, state, handler } = setup()
  handler.pause()
  state.now += 2_000
  await handler.resume()
  expect(calls).toEqual(["renew", "reconnect dropped"])
})

test("a resume with no recorded pause counts as a long absence", async () => {
  const { calls, handler } = setup()
  await handler.resume()
  expect(calls).toEqual(["renew", "reconnect all", "refetch"])
  calls.length = 0
  // The pause was consumed: the next resume needs its own.
  await handler.resume()
  expect(calls).toEqual(["renew", "reconnect all", "refetch"])
})

test("a failed renewal while offline still reconnects, so the app recovers when the network returns", async () => {
  const { calls, state, handler } = setup({ renew: async () => { throw new TypeError("Failed to fetch") } })
  handler.pause()
  state.now += 60_000
  await handler.resume()
  expect(calls).toEqual(["renew", "reconnect all", "refetch"])
})

test("nothing is refreshed when signed out, or when renewal ended the session", async () => {
  const signedOut = setup({ signedIn: false })
  await signedOut.handler.resume()
  expect(signedOut.calls).toEqual([])
  const revoked = setup({ renew: async () => { revoked.state.signedIn = false; throw new Error("Could not renew the session.") } })
  await revoked.handler.resume()
  expect(revoked.calls).toEqual(["renew"])
})

// ── Event streams ────────────────────────────────────────────────

class FakeEventSource {
  static opened: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent<string>) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(public url: string) { FakeEventSource.opened.push(this) }
  close() { this.closed = true }
}
const scope = globalThis as unknown as { EventSource?: unknown; fetch: unknown }
const realFetch = scope.fetch
const ticketOf = (source: FakeEventSource) => new URL(source.url, "http://app").searchParams.get("ticket")
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
let tickets = 0

beforeEach(() => {
  FakeEventSource.opened = []
  tickets = 0
  scope.EventSource = FakeEventSource
  scope.fetch = async () => Response.json({ ticket: `ticket-${++tickets}` })
})
afterEach(() => {
  delete scope.EventSource
  scope.fetch = realFetch
})

test("a forced reconnect replaces an open stream using a fresh ticket", async () => {
  const close = openEventStream({ onMessage: () => {} })
  await settle()
  const [first] = FakeEventSource.opened
  first.onopen?.()
  reconnectEventStreams(false)
  await settle()
  expect(FakeEventSource.opened).toHaveLength(1)
  reconnectEventStreams(true)
  await settle()
  expect(first.closed).toBe(true)
  expect(FakeEventSource.opened.map(ticketOf)).toEqual(["ticket-1", "ticket-2"])
  expect(FakeEventSource.opened[1].closed).toBe(false)
  close()
  expect(FakeEventSource.opened[1].closed).toBe(true)
})

test("a stream that drops is reported, so an idle screen notices a lost connection", async () => {
  let failures = 0
  onEventStreamFailure(() => { failures++ })
  try {
    const close = openEventStream({ onMessage: () => {}, reconnectMs: 60_000 })
    await settle()
    FakeEventSource.opened[0].onopen?.()
    expect(failures).toBe(0)
    FakeEventSource.opened[0].onerror?.()
    expect(failures).toBe(1)
    close()
  } finally { onEventStreamFailure(null) }
})

test("a stream waiting to retry reconnects at once, without a second connection from its timer", async () => {
  const close = openEventStream({ onMessage: () => {}, reconnectMs: 20 })
  await settle()
  // Opened, then dropped: a failure before opening would count against the ticket route.
  FakeEventSource.opened[0].onopen?.()
  FakeEventSource.opened[0].onerror?.()
  reconnectEventStreams(false)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(FakeEventSource.opened).toHaveLength(2)
  close()
})

test("a stream that gave up, or was closed, is not reopened", async () => {
  const closeGaveUp = openEventStream({ onMessage: () => {} })
  const closeClosed = openEventStream({ onMessage: () => {}, reconnectMs: 20 })
  await settle()
  // Opened, then dropped: a failure before opening would count against the ticket route.
  FakeEventSource.opened[0].onopen?.()
  FakeEventSource.opened[0].onerror?.()
  closeClosed()
  reconnectEventStreams(true)
  await settle()
  expect(FakeEventSource.opened).toHaveLength(2)
  closeGaveUp()
})

test("overlapping resumes do not open two connections for one stream", async () => {
  const close = openEventStream({ onMessage: () => {} })
  await settle()
  reconnectEventStreams(true)
  reconnectEventStreams(true)
  await settle()
  expect(FakeEventSource.opened.filter(s => !s.closed)).toHaveLength(1)
  close()
})
