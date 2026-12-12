import { createPortal } from "react-dom"
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { Building2, Maximize2, MessageCircle, X } from "lucide-react"
import { getActiveWorkspace } from "@/lib/auth"
import { OPEN_QUICK_CHAT, isCompanyChatContext, type CompanyChatContext, type QuickChatRequest } from "./events"
import "./quick-chat.css"

const ChatPage = lazy(() => import("@/pages/chat"))

/** One mounted assistant owns the draft, transcript, approvals and stream in both views. */
export function WorkspaceAssistant({ chatSlot }: { chatSlot: HTMLElement | null }) {
  const location = useLocation()
  const navigate = useNavigate()
  const full = /^\/chat(?:\/|$)/.test(location.pathname)
  const routeId = full ? new URLSearchParams(location.search).get("id") : null
  const [session, setSession] = useState({ id: routeId, key: 0 })
  const [origin, setOrigin] = useState<{ sessionKey: number; record: CompanyChatContext }>()
  const company = origin?.sessionKey === session.key && isCompanyChatContext(origin.record, getActiveWorkspace()) ? origin.record : undefined
  const [used, setUsed] = useState(full)
  const [open, setOpen] = useState(false)
  const [request, setRequest] = useState<{ sessionKey: number; draft?: string; companyResearch?: boolean }>()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const route = useRef({ full, navigate })
  useLayoutEffect(() => { route.current = { full, navigate } }, [full, navigate])

  useLayoutEffect(() => {
    if (full) {
      setUsed(true)
      setSession(current => current.id === routeId ? current : { id: routeId, key: current.key + 1 })
    }
  }, [full, routeId])

  useLayoutEffect(() => { setOpen(false) }, [location.pathname])

  // Touch keyboards can cover a fixed composer without resizing the layout viewport.
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const element = panel.current
    if (!open || !viewport || !element) return
    const resize = () => {
      const covered = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      element.style.setProperty("--quick-chat-covered", `${covered}px`)
    }
    resize()
    viewport.addEventListener("resize", resize)
    viewport.addEventListener("scroll", resize)
    return () => {
      viewport.removeEventListener("resize", resize)
      viewport.removeEventListener("scroll", resize)
      element.style.removeProperty("--quick-chat-covered")
    }
  }, [open])

  const rememberConversation = useCallback((id: string) => {
    setSession(current => ({ ...current, id }))
    if (route.current.full) route.current.navigate(`/chat?id=${encodeURIComponent(id)}`, { replace: true })
  }, [])

  const summon = useCallback((draft?: string, record?: CompanyChatContext) => {
    if (record) setOrigin({ sessionKey: session.key, record })
    if (!full && !open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setUsed(true)
      setOpen(true)
    }
    setRequest({ sessionKey: session.key, draft, companyResearch: !!record && !!draft })
  }, [full, open, session.key])

  const dismiss = () => {
    setOpen(false)
    const previous = returnFocus.current
    const target = previous?.isConnected && previous !== document.body && previous.getClientRects().length ? previous : trigger.current
    requestAnimationFrame(() => (target?.isConnected ? target : trigger.current)?.focus({ preventScroll: true }))
  }

  useLayoutEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<QuickChatRequest>).detail
      if (detail?.record !== undefined && !isCompanyChatContext(detail.record, getActiveWorkspace())) return
      summon(typeof detail?.draft === "string" ? detail.draft : undefined, detail?.record)
    }
    const overlayActive = () => Boolean(document.querySelector('[aria-modal="true"]:not([hidden]), dialog:modal') ||
      document.activeElement?.closest('[role="menu"], [role="alertdialog"]'))
    const onKey = (event: KeyboardEvent) => {
      if (window.openGTMDesktop || event.defaultPrevented || event.repeat || event.isComposing || event.altKey ||
          !(event.metaKey || event.ctrlKey) || !event.shiftKey || event.code !== "Space") return
      if (overlayActive()) return
      event.preventDefault()
      summon()
    }
    window.addEventListener(OPEN_QUICK_CHAT, onRequest)
    window.addEventListener("keydown", onKey)
    const unsubscribe = window.openGTMDesktop?.onQuickChat?.(() => {
      if (!overlayActive()) summon()
    })
    return () => {
      window.removeEventListener(OPEN_QUICK_CHAT, onRequest)
      window.removeEventListener("keydown", onKey)
      unsubscribe?.()
    }
  }, [summon])

  const returnToCompany = company && (
    <button type="button" className="quick-chat-record" title={`Return to ${company.name}`} aria-label={`Return to ${company.name}`}
      onClick={() => {
        if (!isCompanyChatContext(company, getActiveWorkspace())) return
        const query = new URLSearchParams(location.pathname === "/companies" ? location.search : "")
        query.set("record", company.recordId)
        setOpen(false)
        navigate({ pathname: "/companies", search: query.toString() })
      }}>
      <Building2 aria-hidden="true" /><span>{company.name}</span>
    </button>
  )

  const launcher = <button ref={trigger} hidden={full || open} className="quick-chat-launch" type="button" onClick={() => summon()}
      aria-label="Open quick chat" title="Open quick chat" aria-haspopup="dialog" aria-expanded={false} aria-controls="workspace-assistant"
      aria-keyshortcuts={window.openGTMDesktop ? undefined : "Control+Shift+Space Meta+Shift+Space"}>
      <MessageCircle aria-hidden="true" />
    </button>
  return <>
    {chatSlot ? createPortal(launcher, chatSlot) : launcher}
    <div ref={panel} id="workspace-assistant" className={full ? "quick-chat-full" : "quick-chat-panel"} hidden={!full && !open}
      role={full ? "region" : "dialog"} aria-label={full ? "Assistant" : "Quick chat"} aria-modal={full ? undefined : false}
      data-open={open && !full ? "" : undefined}
      onKeyDown={event => {
        if (!full && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }
      }}>
      {full && company && <div className="quick-chat-heading">{returnToCompany}</div>}
      {!full && <header className="quick-chat-heading">
        <MessageCircle aria-hidden="true" /><h2>Quick chat</h2>
        {returnToCompany}
        <button type="button" title="Open full assistant" aria-label="Open full assistant"
          onClick={() => { setOpen(false); navigate(session.id ? `/chat?id=${encodeURIComponent(session.id)}` : "/chat") }}><Maximize2 /></button>
        <button type="button" title="Close quick chat" aria-label="Close quick chat" onClick={dismiss}><X /></button>
      </header>}
      {(used || full) && <div className="quick-chat-body">
        <Suspense fallback={<span role="status" className="sr-only">Loading assistant…</span>}>
          <ChatPage key={session.key} activeConvId={session.id} onConversationCreated={rememberConversation}
            compact={!full} request={request?.sessionKey === session.key ? request : undefined} />
        </Suspense>
      </div>}
    </div>
  </>
}
