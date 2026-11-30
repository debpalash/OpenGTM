import { useEffect, useRef, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { useAuth } from "@/lib/auth-context"
import { clearLinkTarget, linkState, subscribeLinks } from "@/lib/deep-link-runtime"
import { toast } from "@/lib/notify"

/**
 * Opens the screen a link points at, on the connected server. While nobody is
 * signed in the target waits: the sign-in page is already showing, and the
 * target opens once the user has signed in. Navigation goes through the router,
 * so an editor with unsaved changes still asks before it is left.
 */
export function DeepLinkNavigator() {
  const { target } = useSyncExternalStore(subscribeLinks, linkState)
  const { user, loading, workspaces, activeWorkspaceId, switchWorkspace } = useAuth()
  const navigate = useNavigate()
  const working = useRef(false)

  const queued = useRef<unknown>(null)

  useEffect(() => {
    if (!target || loading) return
    if (!user) {
      // Going to the screen while signed out lands on sign-in, which remembers
      // where to continue. Whichever of the two navigations runs last, it is this target.
      if (queued.current !== target) { queued.current = target; void navigate(target.path) }
      return
    }
    if (!activeWorkspaceId || working.current) return
    working.current = true
    void (async () => {
      try {
        if (target.workspace && target.workspace !== activeWorkspaceId) {
          if (!workspaces.some(workspace => workspace.id === target.workspace)) {
            toast.error("This link is for a workspace this account cannot open.")
            return
          }
          if (!(await switchWorkspace(target.workspace))) return
        }
        await navigate(target.path)
      } catch {
        toast.error("Could not open the link.")
      } finally {
        working.current = false
        clearLinkTarget(target)
      }
    })()
  }, [target, loading, user, activeWorkspaceId, workspaces, switchWorkspace, navigate])
  return null
}
