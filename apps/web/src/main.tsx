// The blocking head scripts normally run first. Both stores guard against
// double initialization, so a failed pre-paint request cannot blank the app.
import "../public/theme.js"
import "../public/scale.js"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { queryClient } from "./lib/query-client"
import { installFetchInterceptor, restoreNativeSession } from "./lib/auth"
import { watchAppResume } from "./lib/app-resume"
import { watchDeepLinks } from "./lib/deep-link-runtime"
import { watchPushTaps } from "./lib/push-runtime"
import { DeepLinkPrompt } from "./features/connections/deep-link-prompt"
import { PhonePairing } from "./features/connections/phone-pairing"
import { connectivity, flushOfflineCache, recheckConnectivity, startOffline } from "./lib/offline"
import App from "./App"
import { ThemeProvider } from "./design-system/theme/theme-provider"
import "./index.css"
import { reloadForNewBuild } from "@/lib/stale-build"
import { connection, nativeClient } from "./lib/native-connection"
import { ConnectionPicker } from "./features/connections/connection-picker"
import { DesktopChrome } from "./features/connections/desktop-chrome"

// Vite fires this when a page file from an older build is gone.
window.addEventListener("vite:preloadError", () => { reloadForNewBuild() })

// Attach Authorization + X-Workspace-Id to every API request, and funnel 401s
// through the auth context's logout handler. Must run before any fetch fires.
installFetchInterceptor()
// Connectivity, the offline read cache and paused-query handling.
startOffline(queryClient)

const render = () => createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>{nativeClient && <DesktopChrome />}{nativeClient && (!connection || location.pathname === "/connections")
        ? <ConnectionPicker /> : <App />}{nativeClient && <DeepLinkPrompt />}{nativeClient && <PhonePairing />}</ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)

// A phone keeps its server and session in the OS credential store, which can
// only be read asynchronously: load them first, so the first render is signed in.
if (import.meta.env.VITE_OPENGTM_NATIVE === "true") {
  void restoreNativeSession().catch(() => false).then(reloading => {
    if (reloading) return
    render()
    void watchAppResume({
      flush: flushOfflineCache,
      recheck: recheckConnectivity,
      onReconnect: listener => {
        connectivity.subscribe(() => { if (connectivity.getSnapshot().online) listener() })
      }
    })
    void watchDeepLinks().then(watchPushTaps)
  })
} else render()
