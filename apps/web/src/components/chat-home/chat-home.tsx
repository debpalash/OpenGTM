/**
 * Empty-state chat: the entry point to everything OpenGTM does. The mascot,
 * the composer with `/` commands, a few example prompts and a way back into
 * recent conversations, all on the plain page.
 */
import { Link } from "react-router-dom"
import { Building2, MessageSquare } from "lucide-react"
import { useConversations } from "@/lib/hooks"
import { ChatMascot } from "./chat-mascot"
import { SUGGESTIONS, type ChatAction } from "./commands"
import "./chat-home.css"

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"
}

export function ChatHome({ composer, onAction, onCompanies }: {
  composer: React.ReactNode; onAction: (action: ChatAction) => void; onCompanies?: () => void
}) {
  const { data: conversations } = useConversations()
  const recent = (conversations ?? []).slice(0, 3)

  return (
    <div className="relative flex min-h-full flex-col items-center px-3 pt-[max(8vh,24px)] pb-16">
      <ChatMascot />
      <h1 className="mt-1 text-center text-[28px] leading-tight font-semibold tracking-tight text-foreground sm:text-[32px]">
        {greeting()}
      </h1>
      <div className="mt-6 flex w-full justify-center">{composer}</div>

      <section aria-label="Suggestions" className="mt-4 flex w-full max-w-2xl flex-wrap justify-center gap-2">
        {SUGGESTIONS.slice(0, 4).map(s => (
          <button key={s.title} type="button" onClick={() => onAction(s.action)} title={s.body} className="gtm-chat-chip">
            {s.title}
          </button>
        ))}
        {onCompanies && <button type="button" onClick={onCompanies} title="Search saved companies without a model" className="gtm-chat-chip">
          <Building2 aria-hidden="true" className="size-3.5" /> Saved companies
        </button>}
      </section>

      {recent.length > 0 && (
        <section aria-label="Recent conversations" className="mt-10 w-full max-w-2xl">
          <h2 className="mb-2 px-1 text-[12px] font-medium text-muted-foreground">Recent chats</h2>
          <div className="flex flex-col">
            {recent.map(c => (
              <Link key={c.id} to={`/chat?id=${c.id}`}
                className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px] text-foreground hover:bg-[var(--gtm-well)] max-sm:min-h-11">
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
