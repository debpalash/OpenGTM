/**
 * Empty-state chat: the entry point to everything OpenGTM does. Sky backdrop
 * and ink mascot from the sign-in page, the composer with
 * `/` commands, suggestion cards, and a way back into recent conversations.
 */
import { useState } from "react"
import { Link } from "react-router-dom"
import { Building2, ChevronDown, MessageSquare } from "lucide-react"
import { useConversations } from "@/lib/hooks"
import { ChatMascot } from "./chat-mascot"
import { SUGGESTIONS, type ChatAction } from "./commands"
import "./chat-home.css"

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"
}

export function ChatSky() {
  return (
    <div className="gtm-chat-sky pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <svg className="gtm-chat-arcs absolute left-1/2 top-[46%] h-[1400px] w-[1400px] -translate-x-1/2 -translate-y-1/2" viewBox="0 0 1400 1400">
        {[260, 400, 540, 680].map(r => <circle key={r} cx="700" cy="700" r={r} />)}
      </svg>
      <div className="gtm-chat-clouds" />
    </div>
  )
}

export function ChatHome({ composer, onAction, onCompanies }: {
  composer: React.ReactNode; onAction: (action: ChatAction) => void; onCompanies?: () => void
}) {
  const { data: conversations } = useConversations()
  const [showAll, setShowAll] = useState(false)
  const recent = (conversations ?? []).slice(0, 3)

  return (
    <div className="relative flex min-h-full flex-col items-center px-3 pt-[max(3vh,16px)] pb-16">
      <ChatMascot />
      <h1 className="mt-1 text-center text-[28px] leading-tight font-semibold tracking-tight text-foreground sm:text-[32px]">
        {greeting()}
      </h1>
      <div className="mt-6 flex w-full justify-center">{composer}</div>

      <section aria-label="Suggestions" className="mt-4 flex w-full max-w-2xl flex-wrap justify-center gap-2">
        {onCompanies && <button type="button" onClick={onCompanies} title="Search saved companies without a model"
          className="gtm-chat-card inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-muted-foreground">
          <Building2 aria-hidden="true" className="size-3.5" /> Saved companies
        </button>}
        {showAll && SUGGESTIONS.map(s => (
          <button key={s.title} type="button" onClick={() => onAction(s.action)} title={s.body}
            className="gtm-chat-card inline-flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium text-foreground">
            <s.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {s.title}
          </button>
        ))}
        <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}
          className="gtm-chat-card inline-flex items-center gap-1 rounded-full px-3 py-2 text-sm text-muted-foreground">
          {showAll ? "Hide prompts" : "Try a prompt"}
          <ChevronDown aria-hidden="true" className={showAll ? "size-3.5 rotate-180" : "size-3.5"} />
        </button>
      </section>

      {recent.length > 0 && (
        <section aria-label="Recent conversations" className="mt-8 w-full max-w-3xl">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-muted-foreground">Recent chats</h2>
          <div className="flex flex-col gap-1.5 sm:flex-row">
            {recent.map(c => (
              <Link key={c.id} to={`/chat?id=${c.id}`}
                className="gtm-chat-recent flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2.5 text-[13px] text-foreground">
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">{c.title || "Untitled chat"}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
