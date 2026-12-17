import { type FormEvent, useEffect, useRef, useState } from "react"
import { roleLabel } from "@/lib/role-label"
import { useConfirm } from "@/components/dialog-provider"
import { NavLink, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import {
  ArrowUp, Building2, Gauge, Check, ChevronRight, ChevronsUpDown, Keyboard, LogOut, Monitor, Moon,
  MoreHorizontal, Search, SquarePen, Sun, Trash2,
} from "lucide-react"
import { toast } from "@/lib/notify"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel,
  SidebarGroupContent, SidebarHeader, SidebarInput, SidebarMenu, SidebarMenuAction,
  SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar,
} from "@/components/ui/sidebar"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
  DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Kbd } from "@/components/ui/kbd"
import { useConversations, useJobs, useLLMUsage } from "@/lib/hooks"
import { useAuth } from "@/lib/auth-context"
import { useTheme, type ThemePreference } from "@/design-system/theme/use-theme"
import { useUIScale, type UIScalePreference } from "@/design-system/theme/use-ui-scale"
import { deleteConversation } from "@/lib/api"
import { queryClient, queryKeys } from "@/lib/query-client"
import { NAVIGATION_AREAS, isNavigationActive, OPEN_COMMAND_MENU_EVENT, OPEN_SHORTCUTS_EVENT } from "./navigation"
import { NavAreas, useAreaDisclosure } from "./nav-areas"
import "./shell.css"
import { connection } from "@/lib/native-connection"

const RECENT_LIMIT = 8
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]!.toUpperCase()).join("") || "?"

function UsageSummary() {
  const { data: usage } = useLLMUsage()
  if (!usage) return <p className="px-2.5 py-2 text-sm text-muted-foreground">Usage unavailable</p>
  return <dl className="grid gap-2 px-2.5 py-2 text-sm">
    <div className="flex justify-between gap-6"><dt>Today</dt>
      <dd className="tabular-nums text-muted-foreground">{usage.today_calls.toLocaleString()} calls · {usage.today_tokens.toLocaleString()} tokens</dd></div>
    {usage.providers?.map(provider => <div key={provider.provider} className="flex justify-between gap-6"><dt>{provider.provider}</dt>
      <dd className="tabular-nums text-muted-foreground">{provider.calls} / {provider.daily_limit}</dd></div>)}
  </dl>
}

export function AppSidebar() {
  const confirm = useConfirm()
  const serverLabel = connection && new URL(connection).host
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { isMobile, state, setOpen, setOpenMobile } = useSidebar()
  const { data: jobs } = useJobs()
  const { data: conversations } = useConversations()
  const { user, workspaces, activeWorkspaceId, switchWorkspace, switchServer, logout } = useAuth()
  const { preference, setPreference } = useTheme()
  const uiScale = useUIScale()
  const [switching, setSwitching] = useState(false)
  const [chatSearch, setChatSearch] = useState("")
  const [historyOpen, setHistoryOpen] = useState(false)
  const disclosure = useAreaDisclosure(pathname)
  const [newChatOpen, setNewChatOpen] = useState(false)
  const [newChatDraft, setNewChatDraft] = useState("")
  const newChatInput = useRef<HTMLInputElement>(null)
  const activeJobs = (Array.isArray(jobs) ? jobs : []).filter(job => job.status === "running" || job.status === "pending").length
  const matching = (conversations ?? []).filter(chat => chat.title.toLowerCase().includes(chatSearch.toLowerCase()))
  const recent = chatSearch ? matching : matching.slice(0, RECENT_LIMIT)
  const activeWorkspace = workspaces.find(workspace => workspace.id === activeWorkspaceId)
  const iconOnly = state === "collapsed" && !isMobile
  const closeMobile = () => { if (isMobile) setOpenMobile(false) }
  const go = (to: string) => { navigate(to); closeMobile() }

  useEffect(() => {
    if (newChatOpen && (isMobile || state === "expanded")) newChatInput.current?.focus()
  }, [newChatOpen, isMobile, state])

  function toggleNewChat() {
    if (state === "collapsed" && !isMobile) setOpen(true)
    setNewChatOpen(open => !open)
  }

  function openNewChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const draft = newChatDraft.trim()
    if (!draft) return
    setNewChatOpen(false)
    setNewChatDraft("")
    go(`/chat?draft=${encodeURIComponent(draft)}`)
  }

  async function changeWorkspace(id: string) {
    if (id === activeWorkspaceId) return
    setSwitching(true)
    try { if (await switchWorkspace(id)) go("/chat") }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not switch workspace. Try again.") }
    finally { setSwitching(false) }
  }

  async function removeChat(id: string, title: string) {
    if (!await confirm({ title: `Delete conversation “${title || "Untitled chat"}”?`, description: "This cannot be undone.", confirmLabel: "Delete conversation", destructive: true })) return
    try {
      await deleteConversation(id)
      await queryClient.invalidateQueries({ queryKey: queryKeys.conversations.all })
      if (pathname === "/chat" && params.get("id") === id) navigate("/chat")
    } catch { toast.error("Could not delete the conversation. Try again.") }
  }

  return <Sidebar collapsible="icon">
    <SidebarHeader>
      {/* Workspace switcher (shadcn "team switcher") */}
      <SidebarMenu><SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger title="Switch workspace" aria-label={iconOnly ? "Switch workspace, " + (activeWorkspace?.name ?? "OpenGTM") : undefined} disabled={switching} aria-busy={switching}
            render={<SidebarMenuButton size="lg" className="data-popup-open:bg-sidebar-accent" />}>
            <span className="gtm-shell-logo"><img src="/opengtm-mark-v8.svg" alt="" /></span>
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-sm font-semibold">{serverLabel ? activeWorkspace?.name ?? "OpenGTM" : "OpenGTM"}</span>
              <span className="truncate text-xs text-muted-foreground" title={connection ?? undefined}>{serverLabel ?? activeWorkspace?.name ?? "No workspace"}</span>
            </span>
            <ChevronsUpDown className="ml-auto size-4 opacity-50" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side={isMobile ? "bottom" : "right"} sideOffset={6} className="min-w-60">
            {connection && <DropdownMenuItem onClick={() => void switchServer()}><Monitor />Switch server</DropdownMenuItem>}
            <DropdownMenuGroup>
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              {workspaces.map(workspace => (
                <DropdownMenuItem key={workspace.id} onClick={() => void changeWorkspace(workspace.id)}>
                  <span className="flex size-6 items-center justify-center rounded-md border border-border text-xs font-semibold">{initials(workspace.name)}</span>
                  <span className="truncate">{workspace.name}</span>
                  {workspace.id === activeWorkspaceId && <Check className="ml-auto size-4" aria-label="Active" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => go("/agency")}><Building2 aria-hidden="true" />Manage workspaces</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem></SidebarMenu>

      <SidebarMenu className="gap-1.5">
        <SidebarMenuItem>
          <SidebarMenuButton tooltip="Find anything" aria-label={iconOnly ? "Find anything" : undefined} className="gtm-shell-search text-muted-foreground"
            onClick={() => { closeMobile(); window.dispatchEvent(new Event(OPEN_COMMAND_MENU_EVENT)) }}>
            <Search aria-hidden="true" /><span>Find anything</span>
            <Kbd className="ml-auto group-data-[collapsible=icon]:hidden">{isMac ? "⌘" : "Ctrl"} K</Kbd>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>

    <SidebarContent>
      <nav aria-label="Primary navigation">
        <SidebarGroup><SidebarMenu>
          {NAVIGATION_AREAS.filter(area => area.placement === "top").map(area => area.pages[0]!).map(item => <SidebarMenuItem key={item.to}>
            <SidebarMenuButton isActive={isNavigationActive(pathname, item.to)} tooltip={item.label} aria-label={item.label}
              className={item.to === "/chat" ? "gtm-nav-assistant" : undefined}
              render={<NavLink to={item.to} />} onClick={() => { setNewChatOpen(false); closeMobile() }}>
              <item.icon aria-hidden="true" /><span>{item.label}</span>
            </SidebarMenuButton>
            {item.to === "/chat" && <>
              <SidebarMenuAction aria-label="New chat" aria-expanded={newChatOpen} aria-controls="sidebar-new-chat"
                onClick={toggleNewChat} title="New chat">
                <SquarePen aria-hidden="true" />
              </SidebarMenuAction>
              {newChatOpen && <form id="sidebar-new-chat" onSubmit={openNewChat}
                  className="flex items-center gap-1 px-2 pb-2 pt-1 group-data-[collapsible=icon]:hidden">
                <SidebarInput ref={newChatInput} aria-label="New chat prompt" placeholder="Ask anything…" required
                  value={newChatDraft} onChange={event => setNewChatDraft(event.target.value)}
                  onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setNewChatOpen(false); setNewChatDraft("") } }} />
                <button type="submit" aria-label="Open new chat" title="Open new chat" disabled={!newChatDraft.trim()}
                  className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-ring disabled:opacity-40">
                  <ArrowUp className="size-4" aria-hidden="true" />
                </button>
              </form>}
            </>}
          </SidebarMenuItem>)}
        </SidebarMenu></SidebarGroup>
        <NavAreas areas={NAVIGATION_AREAS.filter(area => area.placement === "main")} pathname={pathname}
          iconOnly={iconOnly} disclosure={disclosure} activeTasks={activeJobs} onNavigate={() => { setNewChatOpen(false); closeMobile() }} />
      </nav>

      {!!conversations?.length && <SidebarGroup role="region" aria-label="Recent chats navigation" className="group-data-[collapsible=icon]:hidden">
        <SidebarGroupLabel render={<button type="button" aria-expanded={historyOpen} aria-controls="recent-chat-list" onClick={() => setHistoryOpen(!historyOpen)} />}
          className="cursor-pointer hover:text-sidebar-foreground">
          Recent chats
          <ChevronRight className={`ml-auto transition-transform ${historyOpen ? "rotate-90" : ""}`} aria-hidden="true" />
        </SidebarGroupLabel>
        {historyOpen && <SidebarGroupContent id="recent-chat-list">
          {(conversations?.length ?? 0) > RECENT_LIMIT || chatSearch ? (
            <SidebarInput aria-label="Search recent chats" value={chatSearch} onChange={event => setChatSearch(event.target.value)}
              placeholder="Search chats" className="mb-1 h-7" />
          ) : null}
          <SidebarMenu>{recent.map(chat => <SidebarMenuItem key={chat.id}>
            <SidebarMenuButton size="sm" isActive={pathname === "/chat" && params.get("id") === chat.id}
              render={<NavLink to={`/chat?id=${encodeURIComponent(chat.id)}`} />} onClick={closeMobile}
              className="text-sidebar-foreground/80 data-active:text-sidebar-foreground">
              <span>{chat.title || "Untitled chat"}</span>
            </SidebarMenuButton>
            <DropdownMenu>
              <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={`Actions for ${chat.title}`} />}>
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start">
                <DropdownMenuItem variant="destructive" onClick={() => void removeChat(chat.id, chat.title)}>
                  <Trash2 aria-hidden="true" />Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>)}</SidebarMenu>
          {!recent.length && <p className="px-2 py-2 text-xs text-muted-foreground">No matching chats</p>}
        </SidebarGroupContent>}
      </SidebarGroup>}
    </SidebarContent>

    {/* Account menu (shadcn "nav user") */}
    <SidebarFooter>
      <nav aria-label="Admin navigation">
        <NavAreas areas={NAVIGATION_AREAS.filter(area => area.placement === "footer")} pathname={pathname}
          iconOnly={iconOnly} disclosure={disclosure} activeTasks={0} onNavigate={closeMobile} />
      </nav>
      <SidebarMenu><SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger title="Account menu" aria-label={iconOnly ? [user?.username, roleLabel(user?.role), "Account menu"].join(", ") : undefined} render={<SidebarMenuButton size="lg" className="data-popup-open:bg-sidebar-accent" />}>
            <Avatar className="size-8 rounded-lg">
              <AvatarFallback className="rounded-lg bg-sidebar-primary text-xs font-semibold text-sidebar-primary-foreground">{initials(user?.username ?? "")}</AvatarFallback>
            </Avatar>
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-sm font-medium">{user?.username ?? "Signed out"}</span>
              <span className="truncate text-xs text-muted-foreground">{roleLabel(user?.role)}</span>
            </span>
            <ChevronsUpDown className="ml-auto size-4 opacity-50" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side={isMobile ? "top" : "right"} sideOffset={8} className="gtm-account-menu min-w-64">
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT))}>
                <Keyboard aria-hidden="true" />Keyboard shortcuts<DropdownMenuShortcut>?</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Color theme</DropdownMenuLabel>
              <DropdownMenuRadioGroup className="gtm-account-theme" value={preference} onValueChange={value => setPreference(value as ThemePreference)}>
                {([
                  { value: "light", label: "Light", icon: Sun },
                  { value: "dark", label: "Dark", icon: Moon },
                  { value: "system", label: "System", icon: Monitor },
                ] as const).map(({ value, label, icon: Icon }) => (
                  <DropdownMenuRadioItem key={value} value={value} className="gtm-account-theme-option">
                    <Icon aria-hidden="true" />{label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><Monitor aria-hidden="true" />UI scale<span className="ml-auto text-xs">{uiScale.percent}%</span></DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="gtm-account-menu min-w-56" sideOffset={6}>
                <DropdownMenuRadioGroup value={uiScale.preference}
                  onValueChange={value => uiScale.setPreference(value as UIScalePreference)}>
                  <DropdownMenuRadioItem value="auto">Default · 100%</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="90">Compact · 90%</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="110">Large · 110%</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><Gauge aria-hidden="true" />AI usage</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="gtm-account-menu min-w-56" sideOffset={6}>
                <UsageSummary />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void logout()}><LogOut aria-hidden="true" />Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem></SidebarMenu>
    </SidebarFooter>
    <SidebarRail />
  </Sidebar>
}
