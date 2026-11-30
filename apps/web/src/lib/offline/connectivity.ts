// Connectivity as the app experiences it: the device has a network AND the
// OpenGTM server answers. A phone that leaves the office network is "online"
// to the browser while the workspace is unreachable, so navigator.onLine alone
// is not enough. This module has no browser dependencies; lib/offline/index.ts
// wires it to window events, fetch and React Query.

export type ConnectivityReason = "online" | "device-offline" | "server-unreachable"

export interface ConnectivityState {
  online: boolean
  reason: ConnectivityReason
  /** When this state was entered (epoch ms). */
  since: number
}

export interface ConnectivityEnv {
  /** navigator.onLine. */
  deviceOnline(): boolean
  /** Resolves true when the server answered at all, false on a network failure. */
  probe(): Promise<boolean>
  now(): number
  /** setTimeout; returns a cancel function. */
  schedule(run: () => void, delayMs: number): () => void
}

export const RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 30_000]

export class Connectivity {
  private state: ConnectivityState
  private listeners = new Set<() => void>()
  private checking: Promise<boolean> | null = null
  private cancelRetry: (() => void) | null = null
  private failures = 0
  private env: ConnectivityEnv

  constructor(env: ConnectivityEnv) {
    this.env = env
    const up = env.deviceOnline()
    this.state = { online: up, reason: up ? "online" : "device-offline", since: env.now() }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getSnapshot = () => this.state

  /** The browser reported an online/offline change. Going online is confirmed with the server first. */
  deviceChanged(): Promise<boolean> {
    if (!this.env.deviceOnline()) {
      this.set("device-offline")
      return Promise.resolve(false)
    }
    return this.check()
  }

  /** A request failed at the network level. Confirms with the server before reporting anything. */
  suspectFailure(): void {
    if (this.state.online) void this.check()
  }

  /** Ask the server now. Concurrent callers share one probe. */
  check(): Promise<boolean> {
    if (this.checking) return this.checking
    if (!this.env.deviceOnline()) {
      this.set("device-offline")
      return Promise.resolve(false)
    }
    const run = this.env.probe().catch(() => false).then((reachable) => {
      this.checking = null
      if (!this.env.deviceOnline()) {
        this.set("device-offline")
        return false
      }
      if (reachable) {
        this.failures = 0
        this.set("online")
        return true
      }
      this.set("server-unreachable")
      const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]
      this.failures++
      this.cancelRetry = this.env.schedule(() => {
        this.cancelRetry = null
        void this.check()
      }, delay)
      return false
    })
    this.checking = run
    return run
  }

  private set(reason: ConnectivityReason) {
    if (reason !== "server-unreachable") {
      this.cancelRetry?.()
      this.cancelRetry = null
      if (reason === "device-offline") this.failures = 0
    }
    if (this.state.reason === reason) return
    this.state = { online: reason === "online", reason, since: this.env.now() }
    for (const listener of [...this.listeners]) listener()
  }
}
