import { Navigate } from "react-router-dom"
import { LoaderCircle } from "lucide-react"

import { useAuth } from "@/lib/auth-context"
import LoginPage from "@/pages/login"

/** First visit to an empty instance: create the admin account. Shares the sign-in layout. */
export default function SetupPage() {
  const { user, loading, setupRequired } = useAuth()
  if (loading) {
    return (
      <div role="status" className="flex min-h-screen flex-col items-center justify-center gap-3 text-muted-foreground">
        <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
        <span className="text-sm">Loading setup…</span>
      </div>
    )
  }
  if (user) return <Navigate to="/overview" replace />
  if (!setupRequired) return <Navigate to="/login" replace />
  return <LoginPage setup />
}
