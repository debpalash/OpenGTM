// A quiet line under the toolbar while the workspace cannot be reached. It says
// what the screen is showing (the last data loaded) and nothing more; actions
// that need a connection explain themselves where they are.

import { useSyncExternalStore } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { CloudOff } from "lucide-react"
import { readLastRefreshed, recheckConnectivity, useConnectivity } from "@/lib/offline"
import { refreshedLabel } from "@/lib/offline/query-persistence"

function OfflineLine({ unreachable }: { unreachable: boolean }) {
  const client = useQueryClient()
  const refreshed = useSyncExternalStore(
    (changed) => client.getQueryCache().subscribe(changed),
    () => readLastRefreshed(client)
  )
  return (
    <div className="gtm-offline-bar" role="status" data-offline={unreachable ? "server" : "device"}>
      <CloudOff aria-hidden="true" />
      <p>
        <strong>{unreachable ? "Can’t reach the server." : "You’re offline."}</strong>{" "}
        {refreshed
          ? `Showing data last refreshed ${refreshedLabel(refreshed, Date.now())}.`
          : "Nothing has been loaded on this device yet."}
      </p>
      {unreachable && <button type="button" onClick={() => void recheckConnectivity()}>Try again</button>}
    </div>
  )
}

export function OfflineIndicator() {
  const { online, reason } = useConnectivity()
  return online ? null : <OfflineLine unreachable={reason === "server-unreachable"} />
}
