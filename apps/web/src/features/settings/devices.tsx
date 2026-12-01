import { useCallback, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Globe, Monitor, Smartphone } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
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
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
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
      description: "That device returns to the sign-in page the next time it contacts this server, and removes what it stored for your account.",
      confirmLabel: "Sign out device", destructive: true
    })) return
    await run(async () => { await revokeDeviceSession(device.id); return `${name} was signed out` })
  }

  async function revokeOthers() {
    if (!await confirm({
      title: "Sign out every other device?",
      description: "Only this device stays signed in. The others return to the sign-in page the next time they contact this server.",
      confirmLabel: "Sign out other devices", destructive: true
    })) return
    await run(async () => {
      const count = await revokeOtherDeviceSessions()
      return count === 1 ? "1 other device was signed out" : `${count} other devices were signed out`
    })
  }

  const others = devices.data?.filter(device => !device.current) ?? []
  return <Card>
    <CardHeader>
      <CardTitle>Devices</CardTitle>
      <CardDescription>Browsers, desktop windows and phones signed in to your account on this server. A device you do not use stays listed until its sign-in expires.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3">
      {devices.isPending ? <p role="status">Loading devices…</p> : devices.isError ? <p role="alert">{devices.error.message}</p> : <>
        <ul className="divide-y divide-border rounded-md border" aria-label="Signed-in devices">
          {devices.data.map(device => <li key={device.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 text-sm">
            <PlatformIcon platform={device.platform} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="break-words">{deviceName(device)}</strong>
                {device.current && <Badge variant="secondary">This device</Badge>}
              </div>
              <div className="text-xs text-muted-foreground">
                {signInMethod(device)} · Signed in {new Date(device.created_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}
                {" · "}{device.current ? "Active now" : `Last active ${lastActive(device.last_used_at)}`}
              </div>
            </div>
            {device.current
              ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void logout()}>Sign out</Button>
              : <Button variant="outline" size="sm" disabled={busy} aria-label={`Sign out ${deviceName(device)}`} onClick={() => void revoke(device)}>Sign out</Button>}
          </li>)}
        </ul>
        {devices.data.length === 0 && <p className="text-sm text-muted-foreground">No devices are listed for this sign-in.</p>}
        {others.length > 0 && <Button variant="outline" disabled={busy} onClick={() => void revokeOthers()}>Sign out all other devices</Button>}
      </>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {devices.isSuccess && user && <PairDevice account={user.username} onPaired={refreshDevices} />}
    </CardContent>
  </Card>
}
