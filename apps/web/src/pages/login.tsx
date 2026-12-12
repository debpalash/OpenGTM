import { useEffect, useRef, useState, type ReactNode } from "react"
import { connection, managedLocal, showConnections } from "@/lib/native-connection"
import { useLocation, useNavigate } from "react-router-dom"
import { ArrowLeft, Building2, Eye, EyeOff, KeyRound, LockKeyhole, LogIn, ShieldCheck, Smartphone, User } from "lucide-react"

import { LauncherBrand } from "@/features/connections/launcher-brand"
import { GlassSurface } from "@/features/connections/glass-surface"
import { useDarkCaption } from "@/features/connections/use-dark-caption"
import { LoginScene } from "@/components/login-scene/login-scene"
import { useAuth } from "@/lib/auth-context"
import { openPairing } from "@/lib/deep-link-runtime"
import { mobileSession } from "@/lib/mobile-session"
import { sessionEndNoticePending, takeSessionEndNotice } from "@/lib/session-end"
import { cn } from "@/lib/utils"
import "./login.css"

type AuthMode = "login" | "setup" | "reset"

const COPY: Record<AuthMode, { icon: typeof LogIn; title: string; subtitle?: string; submit: string }> = {
  login: {
    icon: LogIn,
    title: "Sign in to OpenGTM",
    submit: "Sign in",
  },
  setup: {
    icon: ShieldCheck,
    title: "Create the admin account",
    submit: "Create admin account",
  },
  reset: {
    icon: KeyRound,
    title: "Recover access",
    subtitle: "Enter your username. Your OpenGTM administrator resets passwords on this deployment.",
    submit: "Show recovery instructions",
  },
}

function Field({ id, label, icon, children, trailing }: {
  id: string; label: string; icon: ReactNode; children: ReactNode; trailing?: ReactNode
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="text-sm font-medium text-foreground">{label}</label>
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
        {children}
        {trailing && <span className="absolute top-1/2 right-0 -translate-y-1/2">{trailing}</span>}
      </div>
    </div>
  )
}


/** OpenGTM on X; the button is hidden until VITE_OPENGTM_X_URL is set. */
const X_URL = (import.meta.env.VITE_OPENGTM_X_URL as string | undefined) || ""

function XMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

const fieldClass = "gtm-login-field h-11 w-full rounded-xl border pr-3 pl-10 text-base"

/** `setup` renders the first-run admin form (the /setup route); otherwise the sign-in page. */
export default function LoginPage({ setup = false }: { setup?: boolean }) {
  useDarkCaption()
  const { login, completeSetup, setupRequired, setupTokenRequired } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [mode, setMode] = useState<AuthMode>(setup ? "setup" : "login")
  const usernameInput = useRef<HTMLInputElement>(null)
  useEffect(() => { usernameInput.current?.focus() }, [mode])
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Shown once when the server ended this device's session: revoked from another device, or expired.
  // Read while rendering and forgotten once shown: a render may run more than once.
  const [notice, setNotice] = useState<string | null>(() => sessionEndNoticePending()
    ? "Your session on this device ended. Sign in again to continue." : null)
  useEffect(() => { takeSessionEndNotice() }, [])
  const [busy, setBusy] = useState(false)
  const [workspaceSlug, setWorkspaceSlug] = useState("")
  const [workspaceName, setWorkspaceName] = useState("")
  const [setupToken, setSetupToken] = useState("")

  const from = (location.state as { from?: string } | null)?.from ?? "/overview"
  const copy = COPY[mode]
  const ModeIcon = copy.icon

  const changeMode = (nextMode: AuthMode) => {
    setMode(nextMode)
    setError(null)
    setNotice(null)
    setPassword("")
    setConfirmPassword("")
    setShowPassword(false)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setNotice(null)

    if (mode === "setup") {
      if (password !== confirmPassword) {
        setError("Passwords do not match.")
        return
      }
      setBusy(true)
      try {
        await completeSetup({ username: username.trim(), password, workspaceName: workspaceName.trim(), setupToken: setupToken.trim() })
        navigate("/overview", { replace: true })
      } catch (err) {
        setError(err instanceof Error ? err.message : "Setup failed")
        // 409: another visitor finished setup first; hand over to the sign-in page.
        if (err instanceof Error && err.message === "Setup already completed") navigate("/login", { replace: true })
      } finally {
        setBusy(false)
      }
      return
    }

    if (mode === "reset") {
      setNotice("Password recovery is administrator-managed. Share this username with your OpenGTM administrator to reset access.")
      return
    }

    setBusy(true)
    try {
      await login(username.trim(), password)
      navigate(from, { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed")
    } finally {
      setBusy(false)
    }
  }

  const passwordToggle = (
    <button type="button" onClick={() => setShowPassword(value => !value)}
      aria-label={showPassword ? "Hide password" : "Show password"}
      aria-controls={mode === "setup" ? "password confirm-password" : "password"}
      className="flex size-11 items-center justify-center rounded-xl text-muted-foreground outline-none transition-colors hover:bg-black/5 hover:text-foreground focus-visible:shadow-[0_0_0_3px_var(--gtm-focus-ring)] [&_svg]:size-4">
      {showPassword ? <EyeOff /> : <Eye />}
    </button>
  )

  return (
    <main className="gtm-login-page gtm-glass-backdrop dark">
      <div className="gtm-login-sky relative isolate flex flex-col overflow-hidden">
        <LoginScene />

        <header className="gtm-login-header relative z-10 flex flex-wrap items-center gap-3">
          <LauncherBrand refreshStars={false} />
          <div className="gtm-login-server flex items-center gap-2">
            {connection && <button type="button" onClick={showConnections}>Switch server</button>}
            {X_URL && (
              <a href={X_URL} target="_blank" rel="noreferrer" aria-label="OpenGTM on X"
                className="flex size-9 items-center justify-center">
                <XMark className="size-3.5" />
              </a>
            )}
          </div>
        </header>

        <section className="pointer-events-none relative z-10 flex flex-1 items-center justify-center px-3 py-10">
          <div className="gtm-launch pointer-events-auto w-full max-w-[400px]">
            <GlassSurface className="gtm-login-card">
              <div className="gtm-login-glyph mx-auto mb-4 flex size-11 items-center justify-center">
                <ModeIcon className="size-5" aria-hidden="true" />
              </div>
              <h1 className="text-center text-[22px] font-semibold tracking-[-0.02em] text-foreground">{copy.title}</h1>
              {connection && <p className="mt-2 text-center text-sm text-muted-foreground">
                {managedLocal ? "This computer" : <>Server <bdi className="wrap-anywhere font-medium text-foreground">{connection}</bdi></>}
              </p>}
              {copy.subtitle && <p id="login-instructions" className="mx-auto mt-2 max-w-[20rem] text-center text-sm leading-5 text-muted-foreground">{copy.subtitle}</p>}

              <form onSubmit={handleSubmit} className="mt-6 grid gap-3">
                <Field id="username" label="Username" icon={<User />}>
                  <input id="username" ref={usernameInput} autoComplete="username" required value={username}
                    aria-describedby={copy.subtitle ? "login-instructions" : undefined}
                    onChange={event => setUsername(event.target.value)} autoCapitalize="none" spellCheck={false} className={fieldClass} />
                </Field>

                {mode !== "reset" && (
                  <Field id="password" label="Password" icon={<LockKeyhole />} trailing={passwordToggle}>
                    <input id="password" type={showPassword ? "text" : "password"} required
                      autoComplete={mode === "login" ? "current-password" : "new-password"}
                      minLength={mode === "setup" ? 12 : undefined} maxLength={mode === "setup" ? 72 : undefined} value={password}
                      onChange={event => setPassword(event.target.value)} placeholder={mode === "setup" ? "At least 12 characters" : undefined}
                      className={cn(fieldClass, "pr-11")} />
                  </Field>
                )}

                {mode === "setup" && (
                  <>
                    <Field id="confirm-password" label="Confirm password" icon={<LockKeyhole />}>
                      <input id="confirm-password" type={showPassword ? "text" : "password"} required minLength={12} maxLength={72}
                        autoComplete="new-password" value={confirmPassword}
                        onChange={event => setConfirmPassword(event.target.value)}
                        className={fieldClass} />
                    </Field>
                    <Field id="workspace-name" label="Workspace name (optional)" icon={<Building2 />}>
                      <input id="workspace-name" value={workspaceName} onChange={event => setWorkspaceName(event.target.value)}
                        autoComplete="organization" className={fieldClass} />
                    </Field>
                    {setupTokenRequired && !managedLocal && (
                      <Field id="setup-token" label="Setup token" icon={<KeyRound />}>
                        <input id="setup-token" required autoComplete="off" spellCheck={false} value={setupToken}
                          onChange={event => setSetupToken(event.target.value)} placeholder="Setup token from the API log"
                          className={fieldClass} />
                      </Field>
                    )}
                  </>
                )}

                {mode === "login" && (
                  <div className="-mt-1 flex justify-end">
                    <button type="button" disabled={busy} onClick={() => changeMode("reset")}
                      className="min-h-8 rounded px-1 text-[13px] font-medium text-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:shadow-[0_0_0_3px_var(--gtm-focus-ring)]">
                      Forgot password?
                    </button>
                  </div>
                )}

                {error && <p role="alert" className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-[13px] text-destructive">{error}</p>}
                {notice && <p role="status" className="rounded-xl bg-[var(--gtm-accent)]/10 px-3.5 py-2.5 text-[13px] leading-5 text-foreground">{notice}</p>}

                <button type="submit" disabled={busy}
                  className="gtm-login-submit mt-1 h-11 w-full rounded-xl text-[15px] font-semibold disabled:opacity-60">
                  {busy ? (mode === "setup" ? "Creating account…" : "Signing in…") : copy.submit}
                </button>
              </form>

              {mode === "login" && connection && mobileSession() && (
                <button type="button" onClick={() => openPairing({ server: connection ?? "", code: "", fromLink: false })}
                  className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--gtm-control-bezel)] text-[14px] font-medium text-foreground shadow-[var(--gtm-control-shadow)] outline-none transition-[filter] hover:brightness-[0.97] focus-visible:shadow-[0_0_0_3px_var(--gtm-focus-ring)]">
                  <Smartphone className="size-4" aria-hidden="true" />Pair with a computer
                </button>
              )}

              {mode === "login" && !connection && (
                <>
                  <div className="mt-6 flex items-center gap-3" role="presentation">
                    <span className="gtm-login-divider flex-1" />
                    <span className="text-xs text-muted-foreground">Or continue with SSO</span>
                    <span className="gtm-login-divider flex-1" />
                  </div>
                  <form className="mt-4 flex flex-col gap-2 sm:flex-row" onSubmit={event => {
                    event.preventDefault()
                    if (workspaceSlug.trim()) window.location.assign(`/auth/sso/${encodeURIComponent(workspaceSlug.trim())}/login`)
                  }}>
                    <div className="flex-1">
                      <Field id="sso-workspace" label="SSO workspace slug" icon={<Building2 />}>
                        <input id="sso-workspace" value={workspaceSlug} onChange={event => setWorkspaceSlug(event.target.value)}
                          placeholder="workspace-slug" autoComplete="organization" className={cn(fieldClass, "h-10")} />
                      </Field>
                    </div>
                    <button type="submit" disabled={!workspaceSlug.trim()}
                      className="h-10 shrink-0 rounded-xl bg-[var(--gtm-control-bezel)] px-3.5 text-[13px] font-medium text-foreground shadow-[var(--gtm-control-shadow)] outline-none transition-[filter] hover:brightness-[0.97] focus-visible:shadow-[0_0_0_3px_var(--gtm-focus-ring)] disabled:opacity-50">
                      Continue with SSO
                    </button>
                  </form>
                </>
              )}

              <p className="mt-6 text-center text-[13px] text-muted-foreground">
                {mode === "login" && (setupRequired
                  ? <>New to OpenGTM? <button type="button" onClick={() => navigate("/setup")} className="font-medium text-foreground hover:underline">Create the admin account</button></>
                  : <>Ask your workspace admin for an account.</>)}
                {mode === "reset" && <button type="button" onClick={() => changeMode("login")} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"><ArrowLeft className="size-3.5" aria-hidden="true" />Back to sign in</button>}
              </p>
            </GlassSurface>
            <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <LockKeyhole className="size-3.5" aria-hidden="true" /> Credentials stay on your OpenGTM deployment
            </p>
          </div>
        </section>

        <footer className="gtm-login-credits pointer-events-none relative z-10 px-14 pb-5 text-center text-xs text-muted-foreground [&_a]:pointer-events-auto">
          Inspired by{" "}
          <a href="https://dribbble.com/BagasPrayogo" target="_blank" rel="noreferrer" className="underline decoration-current/30 underline-offset-2 hover:text-foreground">Bagas Prayogo</a>
          {" "}(sign-in design) and{" "}
          <a href="https://dribbble.com/koniu" target="_blank" rel="noreferrer" className="underline decoration-current/30 underline-offset-2 hover:text-foreground">koniu</a>
          {" "}(mascot).
        </footer>
      </div>
    </main>
  )
}
