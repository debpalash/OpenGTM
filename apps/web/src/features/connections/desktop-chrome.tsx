import { useEffect } from "react"
import { Ellipsis } from "lucide-react"
import { mobileSession, setSystemBarsDark } from "@/lib/mobile-session"
import "./desktop-chrome.css"

export function DesktopChrome() {
  const desktop = window.openGTMDesktop
  useEffect(() => {
    // A phone has no caption, but the page now reaches under its status bar.
    const setTheme = desktop ? desktop.setCaptionTheme : mobileSession() ? setSystemBarsDark : null
    if (!setTheme) return
    const root = document.documentElement
    const syncCaption = () => void setTheme(root.hasAttribute("data-dark-caption") || root.classList.contains("dark"))
    syncCaption()
    const observer = new MutationObserver(syncCaption)
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-dark-caption"] })
    // A phone reports its insets after the first paint, and again when it is rotated.
    if (!desktop) window.addEventListener("resize", syncCaption)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", syncCaption)
    }
  }, [desktop])
  if (!desktop) return null
  return <div className="desktop-caption" data-mac={desktop.mac}>
    <div className="desktop-caption-drag" aria-hidden="true" />
    <button type="button" aria-label="Workspace menu" title="Workspace menu" aria-haspopup="menu"
      onClick={() => void desktop.openWorkspaceMenu()}>
      <Ellipsis aria-hidden="true" size={19} />
    </button>
  </div>
}
