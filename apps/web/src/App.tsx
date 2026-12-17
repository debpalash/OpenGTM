import { createBrowserRouter, RouterProvider, Outlet, Routes, Route, Navigate, Link, useLocation } from "react-router-dom"
import { Fragment, lazy, Suspense, useMemo, useState, useEffect } from "react"
import { Toaster } from "@/components/ui/sonner"
import { setNavigator } from "@/lib/notify"
import { clearSSORecipe, loginReturnPath, ssoRecipePath } from "@/lib/login-return"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DialogProvider } from "@/components/dialog-provider"
import { RouteError } from "@/components/route-error"
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar"
import { WorkspaceAssistant } from "@/components/quick-chat/workspace-assistant"
import { AppSidebar } from "@/components/app-shell/app-sidebar"
import { getBreadcrumbRoot, getPageTitle } from "@/components/app-shell/navigation"
import { ArrowUpRight, BellRing, CloudOff, LoaderCircle } from "lucide-react"
import { useSSE } from "@/lib/hooks"
import { ShellHeaderContext } from "@/design-system/patterns/shell-header"
import { CommandMenu } from "@/components/command-menu"
import { KeyboardLayer } from "@/components/keyboard/keyboard-layer"
import { QuickLookProvider } from "@/components/quick-look/quick-look"
import { CollectionIntentDialog } from "@/components/collection-intent-dialog"
import { AuthProvider, useAuth } from "@/lib/auth-context"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { NotificationRow } from "@/components/notifications/notification-row"
import { useNotifications } from "@/lib/notifications"
import LoginPage from "@/pages/login"
import SetupPage from "@/pages/setup"
import { LeaveGuardProvider } from "@/features/navigation/leave-guard-provider"
import { DeepLinkNavigator } from "@/features/navigation/deep-link-navigator"
import { PushSync } from "@/features/settings/push-settings"
import { OfflineIndicator } from "@/components/offline-indicator"

// Pages
const OverviewPage = lazy(() => import("@/pages/overview"))
const RecordsPage = lazy(() => import("@/pages/records"))
const LeadsPage = lazy(() => import("@/pages/leads"))
const AudiencesPage = lazy(() => import("@/pages/audiences"))
const LeadDetailPage = lazy(() => import("@/pages/lead-detail"))
const SearchPage = lazy(() => import("@/pages/search"))
const AgentsPage = lazy(() => import("@/pages/agents"))
const TaskDetailPage = lazy(() => import("@/pages/task-detail"))
const CampaignsPage = lazy(() => import("@/pages/campaigns"))
const OutreachPage = lazy(() => import("@/pages/outreach"))
const SourcesPage = lazy(() => import("@/pages/sources"))
const SettingsPage = lazy(() => import("@/pages/settings"))
const AnalyticsPage = lazy(() => import("@/pages/analytics"))
const WorkbooksPage = lazy(() => import("@/pages/workbooks"))
const WorkbookEditorPage = lazy(() => import("@/pages/workbook-editor"))
const SignalsPage = lazy(() => import("@/pages/signals"))
const WorkspacesManagerPage = lazy(() => import("@/pages/workspaces-manager"))
const AutomationsPage = lazy(() => import("@/pages/automations"))
const WatchesPage = lazy(() => import("@/pages/watches"))
const TemplatesPage = lazy(() => import("@/pages/templates"))
const NotificationsPage = lazy(() => import("@/pages/notifications"))


function NotificationBell() {
  const [open, setOpen] = useState(false)
  const query = useNotifications()
  const items = query.data ?? []
  const critical = items.filter(item => item.severity === "critical").length
  const urgent = items.length - critical
  const shown = items.length > 99 ? "99+" : String(items.length)
  // The accessible name starts with the visible count (WCAG 2.5.3 label in name).
  const label = query.isPending ? "Loading notifications" : query.isError
    ? "Notifications unavailable" : `${shown} notifications: ${critical} critical, ${urgent} urgent`

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<button type="button" className="gtm-notification-trigger" aria-label={label} />}>
      <span className="gtm-notification-symbol"><BellRing className="size-[18px]" aria-hidden="true" /></span>
      {(items.length > 0 || query.isPending || query.isError) && <span className="gtm-notification-count" data-severity={critical ? "critical" : urgent ? "urgent" : undefined}>
        {query.isPending ? "…" : query.isError ? "!" : shown}
      </span>}
    </PopoverTrigger>
    <PopoverContent align="end" sideOffset={10} className="w-[min(410px,calc(100vw-24px))] gap-0 overflow-hidden p-0">
      <div className="border-b border-border/70 px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <PopoverTitle className="text-sm font-semibold">Notifications</PopoverTitle>
        </div>
      </div>
      <div className="max-h-[min(420px,calc(100vh-180px))] space-y-1 overflow-y-auto p-2">
        {query.isPending && <p role="status" className="p-4 text-center text-xs text-muted-foreground">Loading notifications…</p>}
        {query.isError && <div role="alert" className="space-y-2 p-4 text-center text-xs">
          <p>Could not load notifications.</p>
          <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => void query.refetch()}>Try again</button>
        </div>}
        {!query.isPending && !query.isError && items.length === 0 && <p className="p-5 text-center text-xs text-muted-foreground">All clear.</p>}
        {!query.isPending && !query.isError && items.slice(0, 4).map(item =>
          <NotificationRow key={item.id} notification={item} compact onNavigate={() => setOpen(false)} />)}
      </div>
      <Link to="/notifications" onClick={() => setOpen(false)}
        className="flex items-center justify-between border-t border-border/70 px-4 py-3 text-xs font-semibold text-primary transition-colors hover:bg-muted/50">
        View all notifications <ArrowUpRight className="size-4" aria-hidden="true" />
      </Link>
    </PopoverContent>
  </Popover>
}

/** Live updates are the normal state, so only an outage that lasts is worth a mark. */
function LiveUpdatesStatus() {
  const { connected } = useSSE()
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (connected) { setPaused(false); return }
    const timer = window.setTimeout(() => setPaused(true), 8000)
    return () => window.clearTimeout(timer)
  }, [connected])
  if (!paused) return null
  return <span role="status" className="gtm-topbar-chip text-muted-foreground" title="Live updates paused">
    <CloudOff className="size-4" aria-hidden="true" /><span className="sr-only">Live updates paused</span>
  </span>
}

interface TopBarProps {
  title: string
  area: string
  setTitleSlot: (node: HTMLDivElement | null) => void
  setActionsSlot: (node: HTMLDivElement | null) => void
  setChatSlot: (node: HTMLSpanElement | null) => void
}

/** The only header in the app: pages fill its title and actions through PageHeader. */
function TopBar({ title, area, setTitleSlot, setActionsSlot, setChatSlot }: TopBarProps) {
  const { activeWorkspaceId, workspaces } = useAuth()
  const workspace = workspaces.find(item => item.id === activeWorkspaceId)
  return (
    <header className="gtm-topbar">
      <SidebarTrigger className="text-muted-foreground" />
      <nav aria-label="Breadcrumb" className="gtm-breadcrumb">
        <span className="sr-only">{area}</span>
        {workspaces.length > 1 && <span className="gtm-workspace-name truncate">{workspace?.name}</span>}
        <span className="gtm-current-page" aria-current="page">{title}</span>
      </nav>
      <div ref={setTitleSlot} className="gtm-title-slot" />
      <div ref={setActionsSlot} className="gtm-actions-slot" />
      <div className="gtm-topbar-tools">
        <LiveUpdatesStatus />
        <span ref={setChatSlot} className="empty:hidden" />
        <NotificationBell />
      </div>
    </header>
  )
}

function AppContent() {
  const [chatSlot, setChatSlot] = useState<HTMLSpanElement | null>(null)
  const [title, setTitleSlot] = useState<HTMLDivElement | null>(null)
  const [actions, setActionsSlot] = useState<HTMLDivElement | null>(null)
  const slots = useMemo(() => ({ title, actions }), [title, actions])
  const location = useLocation()
  useEffect(() => {
    let focused = false
    const focusTitle = () => {
      const title = document.querySelector<HTMLElement>("[data-page-title], main h1")
      if (!title || focused) return
      if (document.querySelector('[role="dialog"]:not([hidden])')) { focused=true;observer.disconnect();return }
      title.tabIndex = -1
      title.focus({ preventScroll: true })
      focused = true
      observer.disconnect()
    }
    const observer = new MutationObserver(focusTitle)
    observer.observe(document.getElementById("main-content") ?? document.body, {childList:true,subtree:true})
    const frame = requestAnimationFrame(focusTitle)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [location.pathname])
  // The chat home paints a sky; the toolbar continues it.
  const isChatHome = location.pathname.replace(/\/$/, "") === "/chat" && !new URLSearchParams(location.search).get("id")


  return (
    <SidebarInset id="main-content" tabIndex={-1} className="gtm-launch overflow-hidden" data-sky={isChatHome || undefined}>
      <TopBar title={getPageTitle(location.pathname)} area={getBreadcrumbRoot(location.pathname)}
        setTitleSlot={setTitleSlot} setActionsSlot={setActionsSlot} setChatSlot={setChatSlot} />
      <OfflineIndicator />
      <ShellHeaderContext value={slots}>
      <div className="flex-1 min-h-0 overflow-y-auto relative">
        {/* Keyed by top-level section: switching sections plays the page
            transition; navigation within a section does not remount. */}
        <div key={location.pathname.split("/")[1] || "root"} className="gtm-page-enter h-full">
        <Suspense fallback={<RouteSpinner />}>
          <Routes>
            <Route path="/overview" element={<OverviewPage />} />
            <Route path="/chat/*" element={<></>} />
            <Route path="/leads/:id" element={<LeadDetailPage />} />
            <Route path="/leads" element={<LeadsPage />} />
            <Route path="/companies" element={<RecordsPage key="company" kind="company" />} />
            <Route path="/people" element={<RecordsPage key="person" kind="person" />} />
            <Route path="/audiences" element={<AudiencesPage />} />
            <Route path="/workbooks/:id" element={<div className="h-full overflow-hidden"><WorkbookEditorPage /></div>} />
            <Route path="/workbooks" element={<WorkbooksPage />} />
            <Route path="/templates" element={<TemplatesPage />} />
            <Route path="/search/*" element={<SearchPage />} />
            <Route path="/agents/:jobId" element={<TaskDetailPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/outreach/*" element={<OutreachPage />} />
            <Route path="/automations/*" element={<AutomationsPage />} />
            <Route path="/watches/*" element={<WatchesPage />} />
            <Route path="/signals/*" element={<SignalsPage />} />
            <Route path="/agency/*" element={<WorkspacesManagerPage />} />
            <Route path="/campaigns/*" element={<CampaignsPage />} />
            <Route path="/sources/*" element={<SourcesPage />} />
            <Route path="/analytics/*" element={<AnalyticsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/settings/*" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/overview" replace />} />
          </Routes>
        </Suspense>
        </div>
        <WorkspaceAssistant chatSlot={chatSlot} />
      </div>
      </ShellHeaderContext>
    </SidebarInset>
  )
}

function RouteSpinner() {
  return (
    <div className="flex h-full min-h-48 items-center justify-center text-muted-foreground" role="status">
      <LoaderCircle className="size-5 animate-spin" />
      <span className="sr-only">Loading page…</span>
    </div>
  )
}

function FullScreenSpinner({ label }: { label?: string }) {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3 text-muted-foreground">
        <LoaderCircle className="size-5 animate-spin" />
        <span className="text-sm">{label ?? "Loading…"}</span>
      </div>
    </div>
  )
}

function Shell() {
  return (
    <QuickLookProvider>
      <div className="gtm-dashboard h-screen w-full overflow-hidden flex">
        <a href="#main-content" className="gtm-skip-link">Skip to main content</a>
        <SidebarProvider defaultOpen={false}>
          <AppSidebar />
          <AppContent />
          <KeyboardLayer />
        </SidebarProvider>
      </div>
      <CommandMenu />
      <CollectionIntentDialog />
    </QuickLookProvider>
  )
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading, activeWorkspaceId, setupRequired } = useAuth()
  const location = useLocation()
  if (loading) return <FullScreenSpinner />
  if (!user) return <Navigate to={setupRequired ? "/setup" : "/login"} replace state={{ from: location.pathname + location.search + location.hash }} />
  if (!activeWorkspaceId) return <FullScreenSpinner label="Loading workspace…" />
  return <Fragment key={activeWorkspaceId}>{children}</Fragment>
}

/** An empty instance has no one to sign in: send visitors to first-run setup. */
function LoginRoute() {
  const { user, loading, setupRequired } = useAuth()
  const location = useLocation()
  const [ssoRecipe] = useState(() => ssoRecipePath(location.hash))
  useEffect(() => { if (ssoRecipe) clearSSORecipe() }, [ssoRecipe])
  if (loading) return <FullScreenSpinner />
  const from = ssoRecipe ?? loginReturnPath(location.state)
  // A stored session confirmed after this page was shown (the server came back
  // into reach) needs no password: continue to where the visitor was going.
  if (user) return <Navigate to={from} replace />
  if (setupRequired) return <Navigate to="/setup" replace state={{ from }} />
  return <LoginPage from={from} />
}

// A data router lets editors block Back/Forward and application navigation
// before their draft is unmounted. Existing shell routes remain unchanged.
function AuthRoot() {
  return (
    <LeaveGuardProvider>
      <AuthProvider>
        <Outlet />
        <DeepLinkNavigator />
        <PushSync />
        <Toaster />
      </AuthProvider>
    </LeaveGuardProvider>
  )
}
const router = createBrowserRouter([
  {
    path: "/",
    element: <AuthRoot />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Navigate to="/overview" replace /> },
      { path: "login", element: <LoginRoute /> },
      { path: "setup", element: <SetupPage /> },
      {
        path: "*",
        element: (
          <RequireAuth>
            <Shell />
          </RequireAuth>
        )
      }
    ]
  }
])
setNavigator((to) => void router.navigate(to))

export default function App() {
  return (
    <TooltipProvider>
      <DialogProvider>
        <RouterProvider router={router} />
      </DialogProvider>
    </TooltipProvider>
  )
}
