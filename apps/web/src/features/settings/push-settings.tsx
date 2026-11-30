import { useEffect, useId, useState, useSyncExternalStore } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { useAuth } from "@/lib/auth-context"
import type { PushController, PushEvent, PushState } from "@/lib/push"
import { pushFor } from "@/lib/push-runtime"

const EVENTS: { id: PushEvent; label: string }[] = [
  { id: "run.completed", label: "A run finishes" },
  { id: "run.failed", label: "A run fails" },
  { id: "draft.review", label: "A draft needs review" }
]
const UNAVAILABLE: PushState = { status: "unavailable", events: [], showDetails: false }
const idle = () => () => {}

/** The signed-in account's notification controller on this phone, or null anywhere else. */
function usePushController(): PushController | null {
  const { user } = useAuth()
  const [found, setFound] = useState<{ user: number; controller: PushController | null } | null>(null)
  useEffect(() => {
    if (!user) return
    let stale = false
    void pushFor(user.id).then(controller => { if (!stale) setFound({ user: user.id, controller }) })
    return () => { stale = true }
  }, [user])
  return user && found?.user === user.id ? found.controller : null
}

export function usePushState(): { controller: PushController | null; state: PushState } {
  const controller = usePushController()
  const state = useSyncExternalStore(controller?.subscribe ?? idle, controller?.state ?? (() => UNAVAILABLE))
  return { controller, state }
}

/** Keeps an earlier opt-in registered for the workspace on screen. Renders nothing and never prompts. */
export function PushSync() {
  const controller = usePushController()
  const { activeWorkspaceId } = useAuth()
  useEffect(() => { if (controller && activeWorkspaceId) void controller.sync() }, [controller, activeWorkspaceId])
  return null
}

export function PushSettings() {
  const { controller, state } = usePushState()
  const id = useId()
  if (!controller || state.status === "unavailable") return null
  const on = state.status === "on"
  const busy = state.status === "working"
  const toggle = (event: PushEvent, checked: boolean) =>
    void controller.update({ events: checked ? [...state.events, event] : state.events.filter(item => item !== event) })
  return <Card>
    <CardHeader>
      <CardTitle>Notifications on this phone</CardTitle>
      <CardDescription>Off until you turn them on. They are sent for the workspace you have open and stop when you sign out.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4 text-sm">
      <label className="flex min-h-11 items-center justify-between gap-3">
        <span id={`${id}-on`} className="font-medium">Notify this phone</span>
        <Switch aria-labelledby={`${id}-on`} checked={on} disabled={busy} onCheckedChange={checked => void (checked ? controller.enable() : controller.disable())} />
      </label>
      {busy && <p role="status" className="text-muted-foreground">Setting up notifications…</p>}
      {state.status === "denied" && <p role="alert">Notifications are turned off for OpenGTM in this phone's settings. Allow them there, then turn this on again.</p>}
      {state.status === "failed" && <p role="alert">{state.error ?? "Could not set up notifications."}</p>}
      <fieldset className="space-y-1" disabled={busy}>
        <legend className="mb-1 font-medium">Notify me when</legend>
        {EVENTS.map(event => <label key={event.id} className="flex min-h-11 items-center gap-3">
          <Checkbox aria-labelledby={`${id}-${event.id}`} checked={state.events.includes(event.id)} onCheckedChange={checked => toggle(event.id, checked === true)} />
          <span id={`${id}-${event.id}`}>{event.label}</span>
        </label>)}
      </fieldset>
      <label className="flex min-h-11 items-center justify-between gap-3">
        <span>
          <span id={`${id}-details`} className="block font-medium">Show details in notifications</span>
          <span id={`${id}-details-help`} className="block text-muted-foreground">Off: a notification only says that a run finished or a draft is waiting. On: it also names the run or the contact, which can be read on the lock screen.</span>
        </span>
        <Switch aria-labelledby={`${id}-details`} aria-describedby={`${id}-details-help`} checked={state.showDetails} disabled={busy} onCheckedChange={checked => void controller.update({ showDetails: checked })} />
      </label>
    </CardContent>
  </Card>
}
