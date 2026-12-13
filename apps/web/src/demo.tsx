import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, Link, Navigate, NavLink, Outlet, RouterProvider } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { Clock3, ExternalLink, LogOut } from 'lucide-react'
import { DialogProvider, useConfirm } from '@/components/dialog-provider'
import { QuickLookProvider } from '@/components/quick-look/quick-look'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { ThemeProvider } from '@/design-system/theme/theme-provider'
import { LeaveGuardProvider } from '@/features/navigation/leave-guard-provider'
import { AuthProvider, useAuth } from '@/lib/auth-context'
import { clearToken, getToken, installFetchInterceptor, setActiveWorkspace, setToken, TOKEN_KEY } from '@/lib/auth'
import { setNavigator } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import './index.css'
import './demo.css'

const Companies = lazy(() => import('@/pages/records'))
const Workbook = lazy(() => import('@/pages/workbook-editor'))
const Outreach = lazy(() => import('@/pages/outreach'))
const root = createRoot(document.getElementById('root')!)
const project = 'https://github.com/debpalash/OpenGTM'
const sessionPath = '/demo/session'

interface Session {
  workspaceId: string
  deadline: number
}

function Notice({ message, retry }: { message: string; retry?: string }) {
  return <main className="demo-notice">
    <img width="44" height="44" src="/opengtm-mark-v8.svg" alt="OpenGTM" />
    <h1 role="status">{message}</h1>
    {retry && <a className="demo-button" href="/">{retry}</a>}
    <a href={project}>Self-host OpenGTM</a>
  </main>
}

function finish(session: Session) {
  if (getToken() === session.workspaceId) {
    clearToken()
    setActiveWorkspace(null)
  }
  root.render(<Notice message="Your demo session has ended." retry="Start a new session" />)
  queryClient.clear()
}

function Timer({ session }: { session: Session }) {
  const remaining = () => Math.max(0, Math.ceil((session.deadline - Date.now()) / 1000))
  const [seconds, setSeconds] = useState(remaining)
  useEffect(() => {
    const update = () => {
      const left = remaining()
      if (!left || getToken() !== session.workspaceId) finish(session)
      else setSeconds(left)
    }
    const changed = (event: StorageEvent) => { if (!event.key || event.key === TOKEN_KEY) update() }
    const interval = window.setInterval(update, 1000)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('pageshow', update)
    window.addEventListener('storage', changed)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('pageshow', update)
      window.removeEventListener('storage', changed)
    }
  }, [session])
  return <span className="demo-clock" role="timer" title="Time remaining in your private demo">
    <Clock3 size={15} />{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
  </span>
}

function Workspace({ session }: { session: Session }) {
  const { loading, activeWorkspaceId, user } = useAuth()
  const confirm = useConfirm()
  const [error, setError] = useState('')
  async function endSession() {
    if (!await confirm({ title: 'End this demo?', description: 'Your drafts will be deleted for all tabs in this browser.', confirmLabel: 'End demo', destructive: true })) return
    const result = await fetch(sessionPath, { method: 'DELETE', headers: {
      Authorization: `Bearer ${session.workspaceId}`, 'X-Workspace-Id': session.workspaceId,
    } }).catch(() => null)
    if (result?.ok || result?.status === 401) finish(session)
    else setError('Could not end the session. Try again.')
  }
  if (loading) return <Notice message="Opening your workspace…" />
  if (!user || activeWorkspaceId !== session.workspaceId) return <Notice message="Session unavailable." retry="Reopen demo" />
  return <div className="demo-shell">
    <header className="demo-bar">
      <Link className="demo-brand" to="/companies"><img width="24" height="24" src="/opengtm-mark-v8.svg" alt="" />OpenGTM <span>Demo</span></Link>
      <nav aria-label="Workspace"><NavLink to="/companies">Companies</NavLink><NavLink to="/workbooks/global-100">Workbook</NavLink><NavLink to="/outreach">Drafts</NavLink></nav>
      <div className="demo-tools">
        <Timer session={session} />
        <button type="button" title="End demo" aria-label="End demo" onClick={endSession}><LogOut size={17} /></button>
        <a className="demo-button" href={project} target="_blank" rel="noreferrer"><ExternalLink size={16} /><span>Self-host</span></a>
      </div>
    </header>
    <div className="demo-info">
      <span>Global 100 snapshot · 5 drafts max · No sends</span>
      <Link to="/companies?record=company-1">Explore Amazon →</Link>
      <span className="demo-privacy">Temporary workspace. Don’t enter private data.</span>
      <a href="/opengtm-source.tar.gz" download>Source</a>
    </div>
    {error && <p role="alert">{error}</p>}
    <main id="main-content" className="min-h-0 flex-1 overflow-auto">
      <Suspense fallback={<p role="status" className="p-5">Loading…</p>}><Outlet /></Suspense>
    </main>
  </div>
}

async function openDemo() {
  root.render(<Notice message="Opening your workspace…" />)
  const start = Date.now()
  const response = await fetch(sessionPath, { method: 'POST' })
  if (!response.ok) {
    const message = response.status === 429 ? 'Demo busy. Try again in a minute.' : 'Session unavailable.'
    root.render(<Notice message={message} retry="Try again" />)
    return
  }
  const { workspaceId, expiresAt, serverTime } = await response.json()
  const session = { workspaceId, deadline: start + expiresAt - serverTime }
  // The workspace marker is not a credential. The Worker also requires an
  // HttpOnly cookie. Keep this entry point independent of native/offline mode.
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  setToken(workspaceId)
  setActiveWorkspace(workspaceId)
  installFetchInterceptor()
  const router = createBrowserRouter([{
    path: '/',
    element: <LeaveGuardProvider><AuthProvider><QuickLookProvider><Workspace session={session} /></QuickLookProvider></AuthProvider></LeaveGuardProvider>,
    errorElement: <Notice message="Could not open this view." retry="Back to demo" />,
    children: [
      { index: true, element: <Navigate to="/companies" replace /> },
      { path: 'companies', element: <Companies kind="company" /> },
      { path: 'workbooks/global-100', element: <div className="h-full overflow-hidden"><Workbook /></div> },
      { path: 'outreach/*', element: <Outreach /> },
      { path: '*', element: <Navigate to="/companies" replace /> },
    ],
  }])
  setNavigator(to => void router.navigate(to))
  root.render(<QueryClientProvider client={queryClient}><ThemeProvider><TooltipProvider><DialogProvider>
    <RouterProvider router={router} /><Toaster />
  </DialogProvider></TooltipProvider></ThemeProvider></QueryClientProvider>)
}

void openDemo().catch(() => root.render(<Notice message="Cannot open the demo. Check your connection and allow site storage." retry="Try again" />))
