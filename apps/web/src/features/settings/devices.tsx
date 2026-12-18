import { useCallback, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Globe, Monitor, Smartphone } from "lucide-react"
import { List, ListRow } from "@/design-system/patterns/workbench"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/dialog-provider"
import { useAuth } from "@/lib/auth-context"
import {
  deviceName, lastActive, listDeviceSessions, revokeDeviceSession, revokeOtherDeviceSessions, signInMethod,
  type DeviceSession
} from "@/lib/device-sessions"
import { toast } from "@/lib/notify"
import { PairDevice } from "./pair-device"

/** Settings → Devices: where the signed-in user is signed in, with a way to end each session. */
export function Devices() {
  const { user } = useAuth()
  return user ? <DeviceList key={user.id} userId={user.id} /> : null
}

function PlatformIcon({ platform }: { platform: DeviceSession["platform"] }) {
  const Icon = platform === "ios" || platform === "android" ? Smartphone : platform === "desktop" ? Monitor : Globe
  return <Icon aria-hidden="true" />
}

function DeviceList({ userId }: { userId: number }) {
  const { logout, user } = useAuth()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const devices = useQuery({
    queryKey: ["device-sessions", userId], retry: false, staleTime: 0,
    queryFn: ({ signal }) => listDeviceSessions(signal)
  })

  const refetch = devices.refetch
  const refreshDevices = useCallback(() => { void refetch() }, [refetch])

  async function run(action: () => Promise<string>) {
    setBusy(true)
    setError("")
    try {
      toast.success(await action())
      await devices.refetch()
    } catch (e) { setError(e instanceof Error ? e.message : "Request failed.") } finally { setBusy(false) }
  }

  async function revoke(device: DeviceSession) {
    const name = deviceName(device)
    if (!await confirm({
      title: `Sign out ${name}?`,
      description: "That device signs out and clears your local account data when it reconnects.",
      confirmLabel: "Sign out device", destructive: true
    })) return
    await run(async () => { await revokeDeviceSession(device.id); return `${name} was signed out` })
  }

  async function revokeOthers() {
    if (!await confirm({
      title: "Sign out every other device?",
      description: "This device stays signed in. Others sign out when they reconnect.",
      confirmLabel: "Sign out other devices", destructive: true
    })) return
    await run(async () => {
      const count = await revokeOtherDeviceSessions()
      return count === 1 ? "1 other device was signed out" : `${count} other devices were signed out`
    })
  }

  const others = devices.data?.filter(device => !device.current) ?? []
  return (
    <section className="space-y-4" aria-label="Device sessions">
      {devices.isPending ? <p role="status">Loading devices…</p> : devices.isError ? <p role="alert">{devices.error.message}</p> : <>
        <List label="Signed-in devices">
          {devices.data.map(device => <ListRow key={device.id}
            icon={<PlatformIcon platform={device.platform} />}
            title={<>{deviceName(device)}{device.current && <span className="provider-summary-meta"> · This device</span>}</>}
            detail={<>{signInMethod(device)} · Signed in {new Date(device.created_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}
              {" · "}{device.current ? "Active now" : `Last active ${lastActive(device.last_used_at)}`}</>}
            trailing={device.current
              ? <Button variant="ghost" disabled={busy} onClick={() => void logout()}>Sign out</Button>
              : <Button variant="ghost" disabled={busy} aria-label={`Sign out ${deviceName(device)}`} onClick={() => void revoke(device)}>Sign out</Button>} />)}
        </List>
        {devices.data.length === 0 && <p className="settings-hint">No devices listed.</p>}
        {others.length > 0 && <Button variant="outline" disabled={busy} onClick={() => void revokeOthers()}>Sign out all other devices</Button>}
      </>}
      {error && <p role="alert" className="settings-error">{error}</p>}
      {devices.isSuccess && user && <PairDevice account={user.username} onPaired={refreshDevices} />}
    </section>
  )
}
