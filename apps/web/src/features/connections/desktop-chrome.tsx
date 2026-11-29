import { useEffect } from "react"
import { Ellipsis } from "lucide-react"
import "./desktop-chrome.css"

export function DesktopChrome() {
  const desktop = window.openGTMDesktop
  useEffect(() => {
    if (!desktop) return
    const root = document.documentElement
    const syncCaption = () => void desktop.setCaptionTheme(root.hasAttribute("data-dark-caption") || root.classList.contains("dark"))
    syncCaption()
    const observer = new MutationObserver(syncCaption)
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-dark-caption"] })
    return () => observer.disconnect()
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
