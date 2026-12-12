import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { keepPairedSession, signedInTo } from "@/lib/auth"
import { closePairing, linkState, subscribeLinks, type PairingRequest } from "@/lib/deep-link-runtime"
import { deviceFields } from "@/lib/device"
import { connectTo, connection, serverOrigin } from "@/lib/native-connection"
import {
  claimPairing, formatPairingCode, normalizePairingCode, PairingError, probeServer, waitForApproval
} from "@/lib/pairing"

// A new request starts the screen over, which abandons whatever the old one was waiting for.
const serials = new WeakMap<PairingRequest, number>()
let serial = 0
function keyOf(request: PairingRequest): number {
  const known = serials.get(request) ?? ++serial
  serials.set(request, known)
  return known
}

/**
 * "Pair with a computer" on the phone: sign in with the one-time code a
 * signed-in desktop or browser shows. Opened from the connection and sign-in
 * screens, or by a scanned `opengtm://pair` link.
 */
export function PhonePairing() {
  const { pairing } = useSyncExternalStore(subscribeLinks, linkState)
  return pairing ? <PairingDialog key={keyOf(pairing)} request={pairing} /> : null
}

type Step =
  | { name: "enter" }
  | { name: "contacting" }
  | { name: "waiting"; server: string; digits: string }
  /** The phone has its session; it is being stored and the server opened. */
  | { name: "opening"; server: string; failed?: boolean }

function PairingDialog({ request }: { request: PairingRequest }) {
  // A link's address and code are shown as they came, to be read and confirmed, not edited.
  const [fromLink, setFromLink] = useState(request.fromLink)
  const [address, setAddress] = useState(request.server)
  const [code, setCode] = useState(request.code && formatPairingCode(request.code))
  const [step, setStep] = useState<Step>({ name: "enter" })
  const [error, setError] = useState("")
  const attempt = useRef<AbortController | null>(null)
  const addressInput = useRef<HTMLInputElement>(null)
  const codeInput = useRef<HTMLInputElement>(null)
  const verification = useRef<HTMLParagraphElement>(null)
  useEffect(() => () => attempt.current?.abort(), [])
  useEffect(() => {
    // The submit button disappears when the computer needs approval.
    if (step.name === "waiting") verification.current?.focus()
  }, [step.name])

  const alreadySignedIn = (server: string) => `This phone is already signed in to ${server}. Sign out first, then pair it.`
  const blocked = fromLink && signedInTo(request.server)

  async function open(server: string) {
    setStep({ name: "opening", server })
    try { await connectTo(server) } catch { setStep({ name: "opening", server, failed: true }) }
  }

  async function pair(event: FormEvent) {
    event.preventDefault()
    setError("")
    let server: string
    try { server = serverOrigin(address) } catch {
      addressInput.current?.focus()
      return setError("Enter the server address shown on your computer, starting with https://.")
    }
    const secret = normalizePairingCode(code)
    if (!secret) {
      codeInput.current?.focus()
      return setError("Enter the 12-character code shown on your computer.")
    }
    if (signedInTo(server)) return setError(alreadySignedIn(server))
    const stop = new AbortController()
    attempt.current = stop
    setStep({ name: "contacting" })
    try {
      await probeServer(server, stop.signal)
      const claim = await claimPairing(server, secret, deviceFields(), stop.signal)
      if (stop.signal.aborted) return
      setStep({ name: "waiting", server, digits: claim.verificationCode.replace(/(\d{3})(\d{3})/, "$1 $2") })
      const tokens = await waitForApproval(claim, { signal: stop.signal })
      if (stop.signal.aborted) return
      setStep({ name: "opening", server })
      await keepPairedSession(server, tokens)
    } catch (reason) {
      if (stop.signal.aborted) return
      setStep({ name: "enter" })
      // The code a link brought may be spent: the fields open for the next one.
      setFromLink(false)
      setError(reason instanceof PairingError ? reason.message : "Could not keep the sign-in on this phone. Pair it again.")
      return
    }
    await open(server)
  }

  // While the session is being stored and the server opened there is nothing to cancel.
  const busy = step.name === "opening" && !step.failed
  return <Dialog open disablePointerDismissal onOpenChange={next => { if (!next && !busy) closePairing() }}>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <DialogTitle>Pair with a computer</DialogTitle>

      {step.name === "enter" || step.name === "contacting" ? <form onSubmit={pair} className="grid gap-3" noValidate>
        {fromLink ? <>
          <DialogDescription>A link asks this phone to sign in to the server below. Nothing has been sent to it yet.</DialogDescription>
          <dl className="grid gap-2">
            <div><dt className="text-xs text-muted-foreground">Server address</dt>
              <dd className="break-all text-base font-semibold" data-testid="pairing-server">{request.server}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Pairing code</dt>
              <dd className="font-mono text-base tracking-wider">{code}</dd></div>
          </dl>
          <p>Continue only if your own computer is showing this code right now and this is your server’s address. Anyone can send a link like this.</p>
          {connection && connection !== request.server &&
            <p className="text-muted-foreground">This phone will leave <span className="break-all">{connection}</span> and open the server above.</p>}
        </> : <>
          <DialogDescription>On a computer or browser signed in to OpenGTM, open Settings, then Devices, and choose Pair a phone. Enter what it shows.</DialogDescription>
          <label className="grid gap-1 font-medium">Server address
            <Input ref={addressInput} required type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://gtm.example.com"
              className="h-11" disabled={step.name === "contacting"} value={address} onChange={e => setAddress(e.target.value)} />
          </label>
          <label className="grid gap-1 font-medium">Pairing code
            <Input ref={codeInput} required autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX"
              className="h-11 font-mono tracking-wider" disabled={step.name === "contacting"} value={code} onChange={e => setCode(e.target.value)} />
          </label>
        </>}
        {step.name === "contacting" && <p role="status">Contacting the server…</p>}
        {(blocked || error) && <p role="alert" className="break-words text-destructive">{blocked ? alreadySignedIn(request.server) : error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="h-11" onClick={closePairing}>Cancel</Button>
          <Button type="submit" className="h-11" disabled={blocked || step.name === "contacting"}>Pair this phone</Button>
        </div>
      </form>

        : step.name === "waiting" ? <div className="grid gap-3">
          <DialogDescription>Check that your computer shows this number, then choose Approve there.</DialogDescription>
          <p ref={verification} tabIndex={-1} className="text-center text-3xl font-semibold tracking-widest">
            <span className="sr-only">Verification number {step.digits.replace(/\s/g, "").split("").join(" ")}</span>
            <span aria-hidden="true" data-testid="pairing-verification">{step.digits}</span>
          </p>
          <p className="text-muted-foreground">If your computer shows a different number, or none, cancel.</p>
          <p role="status" className="break-words">Waiting for approval from {step.server}…</p>
          <Button variant="outline" className="h-11" onClick={closePairing}>Cancel</Button>
        </div>

          : <div className="grid gap-3">
            <DialogDescription className="break-words">Approved by your computer: {step.server}</DialogDescription>
            {step.failed ? <>
              <p role="alert" className="text-destructive">This phone is paired, but the server could not be opened. Check your connection and try again.</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" className="h-11" onClick={closePairing}>Close</Button>
                <Button className="h-11" onClick={() => void open(step.server)}>Open server</Button>
              </div>
            </> : <p role="status">Opening…</p>}
          </div>}
    </DialogContent>
  </Dialog>
}
