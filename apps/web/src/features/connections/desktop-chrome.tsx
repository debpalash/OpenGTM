import { useEffect } from "react"
import { Ellipsis } from "lucide-react"
import { mobileSession, setSystemBarsDark } from "@/lib/mobile-session"
import { connection, managedLocal } from "@/lib/native-connection"
import "./desktop-chrome.css"

export function DesktopChrome() {
  const desktop = window.openGTMDesktop
  // The picker can still have the previous server in session storage.
  const server = desktop && connection && location.pathname !== "/connections"
    ? managedLocal ? "This computer" : new URL(connection).host
    : null
  useEffect(() => {
    if (!desktop) return
    const previous = document.title
    document.title = server ? `${server} — OpenGTM` : "OpenGTM"
    return () => { document.title = previous }
  }, [desktop, server])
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
    {server && <span className="desktop-caption-server" title={server}>
      <span className="sr-only">Server: </span>{server}
    </span>}
    <button type="button" aria-label="Workspace menu" title="Workspace menu" aria-haspopup="menu"
      onClick={() => void desktop.openWorkspaceMenu()}>
      <Ellipsis aria-hidden="true" size={19} />
    </button>
  </div>
}
