import { useLayoutEffect } from "react"

/** Match the native window controls to a locally dark page. */
export function useDarkCaption() {
  useLayoutEffect(() => {
    if (!window.openGTMDesktop) return
    const root = document.documentElement
    root.setAttribute("data-dark-caption", "")
    return () => root.removeAttribute("data-dark-caption")
  }, [])
}
