import { useState, useSyncExternalStore } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { confirmLinkPrompt, dismissLinkPrompt, linkState, subscribeLinks } from "@/lib/deep-link-runtime"

/**
 * A link named a server other than the one the app is connected to. The user
 * sees the full address and decides; cancelling leaves everything as it was.
 */
export function DeepLinkPrompt() {
  const { prompt } = useSyncExternalStore(subscribeLinks, linkState)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  if (!prompt) return null
  const close = () => { setError(""); dismissLinkPrompt() }
  const confirm = async () => {
    setPending(true)
    setError("")
    try { await confirmLinkPrompt() } catch (reason) {
      setError(reason instanceof TypeError ? "Could not reach the server. Check the address and your connection."
        : reason instanceof Error ? reason.message : "Connection failed.")
      setPending(false)
    }
  }
  return <ConfirmDialog open onOpenChange={open => { if (!open) close() }} pending={pending} error={error || undefined}
    title="Open this server?" confirmLabel="Open server" onConfirm={() => void confirm()}
    description={<>
      This link opens <strong className="break-all text-foreground">{prompt.link.server}</strong>
      {prompt.current ? <>, not the server you are connected to ({prompt.current}).</> : "."}{" "}
      {prompt.known ? "You have connected to it from this device before." : "This device has not connected to it before. Open it only if you trust where the link came from."}
      {" "}You will sign in there if you are not signed in already.
    </>} />
}
