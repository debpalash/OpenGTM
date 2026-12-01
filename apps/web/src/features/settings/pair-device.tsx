import { useCallback, useEffect, useRef, useState } from "react"
import { Smartphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { QrCode } from "@/components/qr-code"
import { connection } from "@/lib/native-connection"
import {
  addressReach, approvePairing, createPairing, denyPairing, formatPairingCode, pairingLink, PairingError, readPairing,
  type Pairing
} from "@/lib/pairing"

const PLATFORMS: Record<string, string> = { ios: "iPhone or iPad", android: "Android device", web: "web browser", desktop: "desktop app" }

function remaining(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

const OVER = new Set<Pairing["status"]>(["used", "denied", "cancelled", "expired"])

/**
 * Settings → Devices → Pair a phone. Shows a one-time code as a QR code and as
 * text, then asks the person to approve the phone that presented it. `account`
 * is the signed-in username, `onPaired` runs once a phone has signed in.
 */
export function PairDevice({ account, onPaired }: { account: string; onPaired: () => void }) {
  const server = connection ?? window.location.origin
  const reach = addressReach(server)
  const [open, setOpen] = useState(false)
  const [pairing, setPairing] = useState<(Pairing & { code?: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [now, setNow] = useState(() => Date.now())
  const code = useRef("")

  const start = useCallback(async () => {
    setBusy(true)
    setError("")
    try {
      const created = await createPairing()
      code.current = created.code
      setPairing(created)
      setNow(Date.now())
    } catch (reason) {
      setPairing(null)
      setError(reason instanceof PairingError && reason.kind === "unsupported"
        ? "This server does not support pairing yet. Update the server, or sign in on the phone with your username and password."
        : reason instanceof PairingError && reason.kind === "busy" ? "Too many codes were requested. Wait a minute and try again."
          : reason instanceof PairingError && reason.kind === "denied" ? "Sign out and in again on this device, then pair the phone."
            : "Could not get a pairing code from the server. Try again.")
    } finally { setBusy(false) }
  }, [])

  // Follow the challenge until it is over: a phone presents the code, then collects its session.
  const id = pairing?.id
  const status = pairing?.status
  const interval = pairing?.poll_interval ?? 2
  useEffect(() => {
    if (!open || !id || !status || OVER.has(status)) return
    const stop = new AbortController()
    // Each poll schedules the next, so nothing that re-renders the panel (the countdown does, every second) can put it off.
    const poll = async () => {
      try {
        const next = await readPairing(id, stop.signal)
        if (stop.signal.aborted) return
        setPairing(current => current?.id === id ? { ...next, code: current.code } : current)
      } catch (reason) {
        if (stop.signal.aborted) return
        // The challenge is gone on the server: show it as expired. A network blip is retried by the next poll.
        if (reason instanceof PairingError && reason.kind === "expired") {
          setPairing(current => current?.id === id ? { ...current, status: "expired" } : current)
        }
      }
      timer = setTimeout(poll, interval * 1000)
    }
    let timer = setTimeout(poll, interval * 1000)
    return () => { clearTimeout(timer); stop.abort() }
  }, [open, id, status, interval])

  useEffect(() => {
    if (!open || !status || OVER.has(status)) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [open, status])

  useEffect(() => { if (status === "used") onPaired() }, [status, onPaired])

  async function decide(approve: boolean) {
    if (!pairing) return
    setBusy(true)
    setError("")
    try {
      const next = await (approve ? approvePairing : denyPairing)(pairing.id)
      setPairing({ ...next, code: pairing.code })
    } catch (reason) {
      if (reason instanceof PairingError && (reason.kind === "expired" || reason.kind === "used")) {
        setPairing({ ...pairing, status: reason.kind === "expired" ? "expired" : pairing.status })
        setError(reason.kind === "expired" ? "" : "That request is no longer waiting. Get a new code to try again.")
      } else setError("The server did not accept that. Try again.")
    } finally { setBusy(false) }
  }

  function close() {
    // Leaving the panel withdraws a code nobody has finished using.
    if (pairing && !OVER.has(pairing.status)) void denyPairing(pairing.id).catch(() => undefined)
    setOpen(false)
    setPairing(null)
    setError("")
  }

  if (!open) {
    return <div className="flex flex-wrap items-center gap-3 border-t pt-3">
      <Button variant="outline" onClick={() => { setOpen(true); if (reach.pairable) void start() }}>
        <Smartphone aria-hidden="true" />Pair a phone
      </Button>
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">Sign in on your phone with a one-time code from here, without typing your password on it.</p>
    </div>
  }

  const device = pairing?.device_label.trim() || PLATFORMS[pairing?.platform ?? ""] || "A device"
  const kind = PLATFORMS[pairing?.platform ?? ""]
  const digits = pairing?.verification_code?.replace(/(\d{3})(\d{3})/, "$1 $2")
  return <section aria-labelledby="pair-device-title" className="space-y-3 border-t pt-3 text-sm">
    <h3 id="pair-device-title" className="font-semibold">Pair a phone</h3>
    <dl className="grid gap-1 text-xs">
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">Server address</dt>
        <dd className="break-all font-medium" data-testid="pair-address">{server}</dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">Reachable from</dt>
        <dd><span className="font-medium" data-testid="pair-reach">{reach.label}.</span> {reach.detail}</dd>
      </div>
    </dl>

    {!reach.pairable ? <p role="status">A phone cannot be paired with this address.</p>
      : !pairing ? (busy ? <p role="status">Getting a code…</p> : null)
        : pairing.status === "pending" ? <div className="flex flex-wrap items-start gap-4">
          <QrCode value={pairingLink(server, code.current)} label="Pairing QR code" className="size-44 shrink-0 rounded-md border" />
          <div className="min-w-0 flex-1 space-y-2">
            <p>Scan this code with your phone’s camera and open it in OpenGTM. The phone shows the server address and asks before it connects.</p>
            <p>If the camera does not offer to open OpenGTM, open the app, choose <strong>Pair with a computer</strong> and enter the server address above and this code:<br />
              <code className="text-base font-semibold tracking-wider" data-testid="pair-code">{formatPairingCode(code.current)}</code></p>
            <p className="text-xs text-muted-foreground" role="timer" aria-live="off">It works once and expires in {remaining(pairing.expires_at, now)}.</p>
          </div>
        </div>
          : pairing.status === "claimed" ? <div className="space-y-2" role="group" aria-label="Approve this device">
            <p><strong>{device}</strong>{kind && pairing.device_label.trim() ? ` (${kind})` : ""} wants to sign in as <strong>{account}</strong>.</p>
            <p>Check that the phone shows this number: <strong className="text-lg tracking-widest" data-testid="pair-verification">{digits}</strong></p>
            <p className="text-xs text-muted-foreground">If the phone shows a different number, or you did not start this, choose Deny.</p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void decide(true)}>Approve</Button>
              <Button variant="outline" disabled={busy} onClick={() => void decide(false)}>Deny</Button>
            </div>
          </div>
            : pairing.status === "approved" ? <p role="status">Approved. Waiting for {device} to finish signing in…</p>
              : pairing.status === "used" ? <p role="status">{device} is signed in. You can sign it out from the list above at any time.</p>
                : pairing.status === "denied" ? <p role="status">Pairing was declined. Nothing was shared with that device.</p>
                  : <p role="status">This code expired before a phone finished pairing.</p>}

    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {reach.pairable && (!pairing || OVER.has(pairing.status) || pairing.status === "pending") &&
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void start()}>
          {pairing?.status === "used" ? "Pair another phone" : "New code"}</Button>}
      <Button variant="ghost" size="sm" onClick={close}>{pairing?.status === "used" ? "Done" : "Close"}</Button>
    </div>
  </section>
}
