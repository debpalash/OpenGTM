// The checklist step model: pure functions from the server state to what the card renders, plus the
// dismissal flag. No React here so it is unit-testable.
import type { RecordOverview } from "../../lib/record-overview"
import type { OnboardingState, StepId } from "./onboarding-client"

export type StepAction =
  | { kind: "link"; label: string; to: string }
  | { kind: "sample"; label: string }

export interface ChecklistStep {
  id: StepId
  title: string
  done: boolean
  actions: StepAction[]
}

const titles: Record<StepId, string> = {
  llm_provider: "Connect an AI provider",
  data_source: "Enable a data source",
  data: "Add records",
  enrichment: "Run enrichment"
}

// The server checks workbooks and leads. A CSV can instead create only shared companies or people.
// Count live records, not historical imports (which can be rejected or later deleted).
export function withRecordProgress(state: OnboardingState, overview: RecordOverview): OnboardingState {
  if ((!overview.companies && !overview.people && !overview.workbooks.length && !state.sample_workbook_id) ||
      !state.steps.some(step => step.id === "data" && !step.done)) return state
  const doneCount = state.done_count + 1
  return {
    ...state,
    steps: state.steps.map(step => step.id === "data" ? { ...step, done: true } : step),
    done_count: doneCount,
    complete: doneCount === state.total
  }
}

const importCSV = { kind: "link", label: "Import a CSV", to: "/companies?import=1" } as const
const loadSample = { kind: "sample", label: "Load sample workbook" } as const

/** The collapsed guide suggests work with saved data, not the first missing credential. */
export function nextTask(state: OnboardingState, overview: RecordOverview, insideDemo: boolean): Pick<ChecklistStep, "title" | "actions"> | undefined {
  const sample = state.sample_workbook_id
  const latest = overview.imports[0]
  if (insideDemo && overview.companies) {
    return {
      title: "Open a company’s Outreach brief to check its sources.",
      actions: [{ kind: "link", label: "Review demo companies", to: "/companies" }]
    }
  }
  if ((overview.companies || overview.people) && (latest || !sample)) {
    const actions: StepAction[] = []
    if (overview.companies) actions.push({ kind: "link", label: "Review companies", to: "/companies?sort=updated" })
    if (overview.people) actions.push({ kind: "link", label: "Review people", to: "/people?sort=updated" })
    return { title: "Select rows, then choose More → Create audience. No keys or sends.", actions }
  }
  const workbook = sample ? overview.workbooks.find(book => book.id === sample) : overview.workbooks[0]
  const id = sample || workbook?.id
  if (id) {
    const status = workbook?.status
    const title = status === "failed" || status === "completed_with_errors"
      ? "Check Run history for errors before retrying."
      : status === "running"
        ? "A run is in progress. Check the rows as they fill."
        : workbook?.total_rows === 0
          ? "Use Import to add rows to the workbook."
          : "Pick rows and choose Export selected for a CSV. No run needed."
    return {
      title,
      actions: [{ kind: "link", label: sample ? "Continue sample workbook" : "Open workbook", to: `/workbooks/${encodeURIComponent(id)}` }]
    }
  }
  // The other source of a completed data step is the leads table.
  if (state.steps.some(step => step.id === "data" && step.done)) {
    return { title: "Filter your saved leads to make a shortlist.", actions: [{ kind: "link", label: "Review leads", to: "/leads" }] }
  }
  if (latest && !latest.imported && latest.rejected) {
    return { title: "No rows accepted. Fix the CSV and try again.", actions: [importCSV, loadSample] }
  }
}

/** Expanded checklist. Credentials are never a prerequisite for reviewing saved data. */
export function buildSteps(state: OnboardingState): ChecklistStep[] {
  const sample = state.sample_workbook_id
  const actions = (id: StepId): StepAction[] => {
    switch (id) {
      case "llm_provider":
        return [{ kind: "link", label: "Open AI provider settings", to: "/settings?tab=providers" }]
      case "data_source":
        return [{ kind: "link", label: "Open data sources", to: "/sources" }]
      case "data":
        return [loadSample, importCSV]
      case "enrichment":
        return [
          sample
            ? { kind: "link", label: "Continue sample workbook", to: `/workbooks/${encodeURIComponent(sample)}` }
            : { kind: "link", label: "Open workbooks", to: "/workbooks" }
        ]
    }
  }
  const order: StepId[] = ["data", "enrichment", "data_source", "llm_provider"]
  const ordered = [...state.steps].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return ordered.map((step) => ({
    id: step.id,
    title: titles[step.id],
    done: step.done,
    actions: step.done ? [] : actions(step.id)
  }))
}

/** "2 of 4 done": text, so progress never relies on colour. */
export function progressLabel(state: Pick<OnboardingState, "done_count" | "total">): string {
  return `${state.done_count} of ${state.total} done`
}

/** Polite announcement for a change between two states, or "" when nothing changed. */
export function describeChange(prev: OnboardingState, next: OnboardingState): string {
  const before = new Set(prev.steps.filter((s) => s.done).map((s) => s.id))
  const finished = next.steps.filter((s) => s.done && !before.has(s.id)).map((s) => titles[s.id])
  if (finished.length === 0 && prev.done_count === next.done_count) return ""
  if (next.complete) return "Setup complete. All steps are done."
  const lead = finished.length ? `${finished.join(", ")}: done. ` : ""
  return `${lead}${progressLabel(next)}.`
}

export function showChecklist(state: OnboardingState | undefined, dismissed: boolean): boolean {
  return !!state && !state.complete && !dismissed
}

export function sampleLoadedMessage(created: boolean): string {
  return `Sample workbook ${created ? "loaded" : "already loaded"}. Opening workbook.`
}

// Dismissal lives in localStorage (per browser). Storage can throw or be absent in private windows.
export const DISMISS_KEY ="opengtm.onboarding.dismissed"
export const DISMISS_EVENT = "opengtm:onboarding-dismissal"

// In-memory copy so a dismissal still holds for this page session when storage is unavailable.
let memoryDismissed = false

export function readDismissed(storage?: Pick<Storage, "getItem">): boolean {
  if (memoryDismissed) return true
  try {
    const s = storage ?? (typeof localStorage === "undefined" ? undefined : localStorage)
    return s?.getItem(DISMISS_KEY) === "1"
  } catch {
    return false
  }
}

export function writeDismissed(value: boolean, storage?: Pick<Storage, "setItem" | "removeItem">): void {
  memoryDismissed = value
  try {
    const s = storage ?? (typeof localStorage === "undefined" ? undefined : localStorage)
    if (value) s?.setItem(DISMISS_KEY, "1")
    else s?.removeItem(DISMISS_KEY)
  } catch {
    // Storage unavailable: the in-memory notification below still updates the page.
  }
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(DISMISS_EVENT))
  } catch {
    // no window (tests)
  }
}
