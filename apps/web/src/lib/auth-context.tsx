import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode
} from "react"
import { useLeaveConfirmation } from "@/features/navigation/leave-guard-provider"
import { queryClient } from "./query-client"
import { useConfirm } from "@/components/dialog-provider"
import {
  clearOfflineData, closeOfflineScope, connectivity, draftStore, offlineServer,
  openOfflineScope, recallIdentity, rememberIdentity
} from "./offline"
import { managedLocal, nativeClient } from "./native-connection"
import {
  getToken,
  setToken,
  clearToken,
  getActiveWorkspace,
  setActiveWorkspace,
  onUnauthorized,
  sameDesktopLogin,
  TOKEN_KEY
} from "./auth"

export interface AuthUser {
  id: number
  username: string
  is_admin: boolean
  role: string
}

export interface AuthWorkspace {
  owner_id?: number
  id: string
  name: string
  slug: string
  icon?: string
  is_active?: boolean
}

interface AuthState {
  user: AuthUser | null
  loading: boolean
  workspaces: AuthWorkspace[]
  activeWorkspaceId: string | null
  /** First-run setup: null until GET /auth/setup/status answers. */
  setupRequired: boolean | null
  /** Whether the setup form must carry the SETUP_TOKEN printed in the API log. */
  setupTokenRequired: boolean
  login: (username: string, password: string) => Promise<void>
  completeSetup: (input: SetupInput) => Promise<void>
  logout: () => Promise<void>
  switchWorkspace: (id: string) => Promise<boolean>
  refreshWorkspaces: () => Promise<void>
}

export interface SetupInput {
  username: string
  password: string
  workspaceName?: string
  setupToken?: string
}

const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within <AuthProvider>")
  return ctx
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { request: confirmLeave, cancel: cancelLeave } = useLeaveConfirmation()
  const confirm = useConfirm()
  const changingContext = useRef(false)
  // Set while the shell is open on a remembered identity that the server has
  // not confirmed yet (the app started without a connection).
  const unverified = useRef(false)
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [workspaces, setWorkspaces] = useState<AuthWorkspace[]>([])
  const [activeWorkspaceId, setActiveId] = useState<string | null>(
    getActiveWorkspace()
  )
  const [setupRequired, setSetupRequired] = useState<boolean | null>(null)
  const [setupTokenRequired, setSetupTokenRequired] = useState(false)

  // Load the caller's workspaces and settle on an active one. The active id is
  // persisted to localStorage so the fetch interceptor can attach X-Workspace-Id
  // before any data query fires.
  const loadWorkspaces = useCallback(async () => {
    const res = await fetch("/api/workspaces")
    if (!res.ok) return null
    const data = await res.json()
    const list: AuthWorkspace[] = data.workspaces ?? []
    setWorkspaces(list)

    const serverActive: string | null = data.active_id ?? null
    const preferred = getActiveWorkspace()
    const chosen = list.some((workspace) => workspace.id === preferred)
      ? preferred
      : list.some((workspace) => workspace.id === serverActive)
        ? serverActive
        : (list[0]?.id ?? null)
    if (chosen) {
      setActiveWorkspace(chosen)
      setActiveId(chosen)
      // If the server has no active workspace recorded yet, persist our choice
      // (fire-and-forget; membership is already guaranteed for listed workspaces).
      if (!serverActive) {
        fetch("/api/workspaces/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspace_id: chosen })
        }).catch(() => {})
      }
    }
    return list
  }, [])
  const refreshWorkspaces = useCallback(async () => { await loadWorkspaces() }, [loadWorkspaces])

  const loadUser = useCallback(async () => {
    if (!getToken()) {
      setUser(null)
      setLoading(false)
      return
    }
    try {
      const res = await fetch("/auth/me")
      if (!res.ok) {
        setUser(null)
        return
      }
      const me: AuthUser = await res.json()
      const remembered = recallIdentity<AuthUser, AuthWorkspace>()
      if (unverified.current && remembered && remembered.user.id !== me.id) {
        // The session belongs to someone other than the account whose cached
        // workspace was on screen. Nothing from it may be shown or applied.
        closeOfflineScope()
        queryClient.clear()
      }
      unverified.current = false
      setUser(me)
      const list = await loadWorkspaces()
      const workspace = getActiveWorkspace()
      if (list && workspace) {
        rememberIdentity({ user: me, workspaces: list })
        await openOfflineScope(me.id, workspace)
      }
    } catch {
      // The server could not be reached. A native shell reopens the workspace
      // this account last used from its device cache; the identity is checked
      // again on reconnect, before anything is saved.
      const remembered = recallIdentity<AuthUser, AuthWorkspace>()
      const workspace = getActiveWorkspace()
      if (remembered && workspace && remembered.workspaces.some((item) => item.id === workspace)) {
        unverified.current = true
        connectivity.suspectFailure()
        await openOfflineScope(remembered.user.id, workspace)
        setWorkspaces(remembered.workspaces)
        setActiveId(workspace)
        setUser(remembered.user)
      } else setUser(null)
    } finally {
      setLoading(false)
    }
  }, [loadWorkspaces])

  // Wire the global 401 handler and validate any persisted token on mount.
  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const ssoToken = nativeClient ? null : fragment.get("sso_access_token")
    if (ssoToken) {
      setToken(ssoToken)
      window.history.replaceState(
        {},
        "",
        window.location.pathname + window.location.search
      )
    }
    onUnauthorized(() => {
      cancelLeave()
      // Revoked sessions cannot wait for a discard decision. Clear private data
      // immediately; explicit user sign-out uses the leave guard below.
      // Unsaved drafts stay for the same account to finish after signing in.
      unverified.current = false
      void clearOfflineData({ drafts: false })
      queryClient.clear()
      setUser(null)
      setWorkspaces([])
      setActiveId(null)
    })
    loadUser()
    // Unreachable status endpoint: fall back to the normal login flow.
    fetch("/auth/setup/status")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: { setup_required?: boolean; token_required?: boolean } | null
        ) => {
          setSetupRequired(data?.setup_required === true)
          setSetupTokenRequired(data?.token_required === true)
        }
      )
      .catch(() => setSetupRequired(false))
  }, [loadUser, cancelLeave])

  // Back in contact after an offline start: confirm who is signed in.
  useEffect(() => connectivity.subscribe(() => {
    if (connectivity.getSnapshot().online && unverified.current) void loadUser()
  }), [loadUser])

  const login = useCallback(
    async (username: string, password: string) => {
      const body = new URLSearchParams()
      body.set("username", username)
      body.set("password", password)
      const res = await fetch("/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || "Incorrect username or password")
      }
      const data = await res.json()
      setToken(data.access_token, data.refresh_token)
      setLoading(true)
      await loadUser()
    },
    [loadUser]
  )

  const completeSetup = useCallback(
    async (input: SetupInput) => {
      const account = { username: input.username, password: input.password, workspace_name: input.workspaceName || undefined }
      let res: Response
      if (managedLocal && window.openGTMDesktop) {
        const result = await window.openGTMDesktop.setupLocalAdmin(account)
        res = Response.json(result.body, { status: result.status })
      } else {
        res = await fetch("/auth/setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...account, setup_token: input.setupToken || undefined })
        })
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (res.status === 409) setSetupRequired(false)
        const detail = Array.isArray(err.detail)
          ? err.detail
              .map((d: { msg?: string }) => d.msg)
              .filter(Boolean)
              .join(" ")
          : err.detail
        throw new Error(detail || "Setup failed")
      }
      const data = await res.json()
      setToken(data.access_token, data.refresh_token)
      setSetupRequired(false)
      setLoading(true)
      await loadUser()
    },
    [loadUser]
  )

  // Session identity is shared across tabs; workspace selection is tab-bound.
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (
        event.storageArea !== localStorage ||
        (event.key !== TOKEN_KEY && event.key !== null)
      )
        return
      if (sameDesktopLogin(event.oldValue, event.newValue)) return
      cancelLeave()
      void queryClient.cancelQueries()
      closeOfflineScope()
      queryClient.clear()
      setUser(null)
      setWorkspaces([])
      setActiveId(null)
      setLoading(true)
      void loadUser()
    }
    window.addEventListener("storage", changed)
    return () => window.removeEventListener("storage", changed)
  }, [loadUser, cancelLeave])

  const logout = useCallback(async () => {
    if (changingContext.current) return
    changingContext.current = true
    try {
      if (!(await confirmLeave("Sign out"))) return
      // Signing out removes everything this device keeps for the account.
      const drafts = user ? draftStore.count(offlineServer, user.id) : 0
      if (drafts && !(await confirm({
        title: "Sign out and remove unsaved drafts?",
        description: `${drafts === 1 ? "1 outreach draft has" : `${drafts} outreach drafts have`} edits saved only on this device. Signing out removes them. Open Outreach first to save or copy them.`,
        confirmLabel: "Sign out and remove",
        cancelLabel: "Stay signed in",
        destructive: true
      }))) return
      await queryClient.cancelQueries()
      unverified.current = false
      await clearOfflineData({ drafts: true, userId: user?.id })
      queryClient.clear()
      clearToken()
      setActiveWorkspace(null)
      setUser(null)
      setWorkspaces([])
      setActiveId(null)
    } finally {
      changingContext.current = false
    }
  }, [confirmLeave, confirm, user])

  const switchWorkspace = useCallback(
    async (id: string) => {
      if (id === getActiveWorkspace()) return true
      if (changingContext.current) return false
      changingContext.current = true
      try {
        if (!(await confirmLeave("Switch workspaces"))) return false
        const res = await fetch("/api/workspaces/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspace_id: id })
        })
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          throw new Error(err.detail || "Workspace access denied")
        }
        // Query keys are not yet workspace-scoped. Never reuse the previous
        // workspace's records, selection sources, or in-flight query results.
        await queryClient.cancelQueries()
        closeOfflineScope()
        queryClient.clear()
        setActiveWorkspace(id)
        setActiveId(id)
        if (user) void openOfflineScope(user.id, id)
        await loadWorkspaces()
        return true
      } finally {
        changingContext.current = false
      }
    },
    [loadWorkspaces, confirmLeave, user]
  )

  return (
    <AuthContext.Provider
      value={{
        user,
        loading: loading || setupRequired === null,
        workspaces,
        activeWorkspaceId,
        setupRequired,
        setupTokenRequired,
        login,
        completeSetup,
        logout,
        switchWorkspace,
        refreshWorkspaces
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
