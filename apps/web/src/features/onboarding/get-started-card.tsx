import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "react-router-dom"
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Circle, Globe, Loader2, X } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { getActiveWorkspace } from "@/lib/auth"
import type { RecordOverview } from "@/lib/record-overview"
import type { GlobalDemo } from "./global-demo-action"
import { fetchOnboarding, loadSampleWorkbook, type OnboardingState } from "./onboarding-client"
import {
  DISMISS_EVENT,
  buildSteps,
  describeChange,
  nextTask,
  progressLabel,
  readDismissed,
  sampleLoadedMessage,
  showChecklist,
  withRecordProgress,
  writeDismissed
} from "./onboarding-steps"
import "./get-started.css"

// First four rows of demoseed. Keep this preview local so visiting Overview
// never creates a workbook, contacts a company or needs provider credentials.
const previewRows = [
  ["Stripe", "stripe.com"],
  ["Notion", "notion.so"],
  ["Figma", "figma.com"],
  ["Vercel", "vercel.com"]
] as const

function SamplePreview() {
  return (
    <table className="getstarted-preview" aria-label="Sample workbook preview">
      <thead><tr><th scope="col">Company</th><th scope="col">Website</th></tr></thead>
      <tbody>
        {previewRows.map(([name, website]) => (
          <tr key={website}>
            <th scope="row"><span aria-hidden="true">{name[0]}</span>{name}</th>
            <td>{website}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function subscribeDismissal(notify: () => void) {
  window.addEventListener(DISMISS_EVENT, notify)
  window.addEventListener("storage", notify)
  return () => {
    window.removeEventListener(DISMISS_EVENT, notify)
    window.removeEventListener("storage", notify)
  }
}

/**
 * "Get started" checklist at the top of the overview. Step state comes from the server (computed from real
 * workspace data), so it is never stale after the user does the work elsewhere. The live region is always
 * mounted so the last step finishing, or the card being dismissed, is still announced as the card goes away.
 */
export function GetStartedCard({ overview, demo }: { overview?: RecordOverview; demo: GlobalDemo }) {
  const { activeWorkspaceId } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const queryKey = ["onboarding", activeWorkspaceId]
  const dismissed = useSyncExternalStore(subscribeDismissal, () => readDismissed(), () => false)
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchOnboarding(signal),
    refetchOnMount: "always",
    refetchInterval: 30000
  })
  const [announcement, setAnnouncement] = useState("")
  const [sampleError, setSampleError] = useState("")
  const [expanded, setExpanded] = useState(false)
  const previous = useRef<OnboardingState | undefined>(undefined)

  const state = useMemo(() => query.data && overview && withRecordProgress(query.data, overview), [query.data, overview])
  useEffect(() => {
    if (!state) return
    if (previous.current) {
      const message = describeChange(previous.current, state)
      if (message) setAnnouncement(message)
    }
    previous.current = state
  }, [state])

  const sample = useMutation({
    mutationFn: () => loadSampleWorkbook(),
    onMutate: () => {
      setSampleError("")
      setAnnouncement("Loading the sample workbook.")
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey })
      void queryClient.invalidateQueries({ queryKey: ["record-overview", activeWorkspaceId] })
      void queryClient.invalidateQueries({ queryKey: ["workbooks", "list"] })
    },
    onError: (error: Error) => {
      setSampleError(error.message)
      setAnnouncement(error.message)
    }
  })

  // Per-call callbacks are dropped on unmount, e.g. if the user opens Import while this is pending.
  function openSample() {
    sample.mutate(undefined, {
      onSuccess: (result) => {
        if (getActiveWorkspace() !== activeWorkspaceId) return
        setAnnouncement(sampleLoadedMessage(result.created))
        navigate(`/workbooks/${encodeURIComponent(result.workbook_id)}`)
      }
    })
  }

  const dismiss = () => {
    writeDismissed(true)
    setAnnouncement("Setup guide hidden. Choose Show setup guide in the command menu to bring it back.")
  }

  const visible = showChecklist(state, dismissed)
  const task = visible && state && overview ? nextTask(state, overview, demo.inside) : undefined
  const firstRun = !task && !demo.inside && overview && !overview.imports.length && !overview.running_workbooks && !overview.failed_workbooks
  const welcome = firstRun && !expanded
  const steps = visible && state && (expanded || !task) ? buildSteps(state) : []
  const visibleSteps = expanded ? steps : task ? [{ id: "next", done: false, ...task }] : steps.slice(0, 1)
  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      {!dismissed && query.isError && !query.data && (
        <div className="overview-notice" role="alert">
          Could not load the setup guide.{" "}
          <button disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</button>
        </div>
      )}
      {visible && state && (
        <section className="workbench-panel getstarted" data-expanded={expanded} data-first-run={firstRun} aria-labelledby="getstarted-title">
          <div className="getstarted-head">
            <h2 id="getstarted-title">Get started</h2>
            <div className="getstarted-head-side">
              <Button variant="ghost" size="sm" className="getstarted-progress"
                onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
                aria-controls="getstarted-steps"
                aria-label={`${expanded ? "Show next setup step" : "Show all setup steps"}, ${progressLabel(state)}`}>
                {progressLabel(state)}
                <ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={dismiss} aria-label="Dismiss setup guide" title="Dismiss setup guide">
                <X aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div className="getstarted-bar" aria-hidden="true">
            <span style={{ width: `${state.total ? (state.done_count / state.total) * 100 : 0}%` }} />
          </div>
          {welcome && (
            <>
              <div className="getstarted-welcome">
                <h3>Global 100</h3>
                <p>Check Amazon’s sources and edit a draft.</p>
                <p>Separate workspace · $0 · No keys or sends</p>
                <Button disabled={demo.busy || sample.isPending} onClick={() => void demo.openDemo("amazon")}>
                  {demo.busy ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : <Globe aria-hidden="true" />}
                  {demo.busy ? "Opening…" : demo.installed ? "Open demo" : "Install demo"}
                </Button>
              </div>
              <div className="getstarted-local">
                <h3>This workspace</h3>
                <p>25 sample companies · No automatic run</p>
              </div>
            </>
          )}
          <ol id="getstarted-steps" className="getstarted-steps">
            {visibleSteps.map((step) => (
              <li key={step.id} className="getstarted-step" data-done={step.done || undefined}>
                {expanded && <span className="getstarted-mark" aria-hidden="true">
                  {step.done ? <Check /> : <Circle />}
                </span>}
                <div className={!expanded && !task ? "sr-only" : "getstarted-body"}>
                  <strong>{step.title}</strong>
                  {expanded && step.id !== "data" && !step.done && <span className="text-xs text-muted-foreground"> (optional)</span>}
                  {expanded && <span className="sr-only">{step.done ? " — Done" : " — To do"}</span>}
                </div>
                {step.actions.length > 0 && (
                  <div className="getstarted-actions">
                    {step.actions.map((action, i) =>
                      action.kind === "link" ? (
                        // A real link (not a button role) styled like a button: it navigates.
                        <Link key={action.label} to={action.to} className={buttonVariants({ variant: i === 0 && !expanded ? "default" : "outline" })}>
                          {action.label}
                          <ArrowRight aria-hidden="true" />
                        </Link>
                      ) : (
                        <Button
                          key={action.label}
                          variant={welcome || i > 0 ? "outline" : "default"}
                          disabled={sample.isPending || demo.busy}
                          onClick={openSample}
                        >
                          {sample.isPending && <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />}
                          {action.label}
                        </Button>
                      )
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {sampleError && <p className="getstarted-error" role="alert">{sampleError}</p>}
          {welcome && (
            <>
              <SamplePreview />
              {/* An excerpt from the bundled snapshot, not a live lookup or the user's edited record. */}
              <div className="getstarted-brief">
                <div><strong>Amazon</strong><span>AWS · Amazon Stores</span></div>
                <a href="https://www.aboutamazon.com/what-we-do" target="_blank" rel="noopener noreferrer">
                  Source: About Amazon <ArrowUpRight aria-hidden="true" />
                </a>
              </div>
            </>
          )}
        </section>
      )}
    </>
  )
}
