import { Navigate, useLocation } from "react-router-dom"
import { LoaderCircle } from "lucide-react"

import { useAuth } from "@/lib/auth-context"
import { loginReturnPath } from "@/lib/login-return"
import LoginPage from "@/pages/login"

/** First visit to an empty instance: create the admin account. Shares the sign-in layout. */
export default function SetupPage() {
  const { user, loading, setupRequired } = useAuth()
  const from = loginReturnPath(useLocation().state)
  if (loading) {
    return (
      <div role="status" className="flex min-h-screen flex-col items-center justify-center gap-3 text-muted-foreground">
        <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
        <span className="text-sm">Loading setup…</span>
      </div>
    )
  }
  if (user) return <Navigate to={from} replace />
  if (!setupRequired) return <Navigate to="/login" replace state={{ from }} />
  return <LoginPage setup from={from} />
}
