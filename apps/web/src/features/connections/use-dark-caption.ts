import { useLayoutEffect } from "react"
import { mobileSession } from "@/lib/mobile-session"

/** Match the native window controls, or a phone's status bar, to a locally dark page. */
export function useDarkCaption() {
  useLayoutEffect(() => {
    if (!window.openGTMDesktop && !mobileSession()) return
    const root = document.documentElement
    root.setAttribute("data-dark-caption", "")
    return () => root.removeAttribute("data-dark-caption")
  }, [])
}
