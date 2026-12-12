import { beforeEach, expect, test } from "bun:test"
import type { OnboardingState, StepId } from "../src/features/onboarding/onboarding-client"
import type { RecordOverview } from "../src/lib/record-overview"
import {
  DISMISS_KEY,
  buildSteps,
  describeChange,
  nextTask,
  progressLabel,
  readDismissed,
  sampleLoadedMessage,
  showChecklist,
  withRecordProgress,
  writeDismissed
} from "../src/features/onboarding/onboarding-steps"

const make = (done: StepId[], sample: string | null = null): OnboardingState => {
  const ids: StepId[] = ["llm_provider", "data_source", "data", "enrichment"]
  return {
    steps: ids.map((id) => ({ id, done: done.includes(id) })),
    done_count: done.length,
    total: 4,
    complete: done.length === 4,
    sample_workbook_id: sample
  }
}

test("progress is text, not colour", () => {
  expect(progressLabel(make(["llm_provider", "data_source"]))).toBe("2 of 4 done")
  expect(progressLabel(make([]))).toBe("0 of 4 done")
})

const overview: RecordOverview = {
  companies: 0, people: 0, people_with_email: 0, verified_emails: 0, companies_needing_domain: 0,
  running_workbooks: 0, failed_workbooks: 0, workbooks: [], imports: [], sampled_at: "2026-10-20T09:00:00Z"
}
const batch = { source: "import:targets", imported: 3, rejected: 0, created_at: overview.sampled_at }

test("records from a CSV count once, even without a workbook or legacy lead", () => {
  const state = make([])
  const summary = { ...overview, people: 3, imports: [batch] }
  const progress = withRecordProgress(state, summary)
  expect(progressLabel(progress)).toBe("1 of 4 done")
  expect(describeChange(state, progress)).toBe("Add records: done. 1 of 4 done.")
  expect(withRecordProgress(progress, summary).done_count).toBe(1)
  expect(nextTask(progress, summary, false)?.actions).toEqual([
    { kind: "link", label: "Review people", to: "/people?sort=updated" }
  ])
  expect(withRecordProgress(state, { ...overview, imports: [batch] }).done_count).toBe(0)
})

test("a failed import offers a retry without claiming a saved list", () => {
  const summary = { ...overview, imports: [{ ...batch, imported: 0, rejected: 3 }] }
  const state = withRecordProgress(make([]), summary)
  expect(state.done_count).toBe(0)
  expect(nextTask(state, summary, false)?.actions[0]).toMatchObject({ to: "/companies?import=1" })
})

test("an import remains reachable alongside the sample and both record types", () => {
  const state = make(["data"], "sample")
  const summary = { ...overview, companies: 2, people: 3, imports: [batch] }
  expect(nextTask(state, summary, false)?.actions).toEqual([
    { kind: "link", label: "Review companies", to: "/companies?sort=updated" },
    { kind: "link", label: "Review people", to: "/people?sort=updated" }
  ])
})

test("sample results never hand off to credentials, even after enrichment", () => {
  const state = make(["data", "enrichment"], "my/sample")
  const book = { id: "my/sample", name: "Sample", status: "completed_with_errors", total_rows: 25, completed_rows: 20, updated_at: null }
  const task = nextTask(state, { ...overview, workbooks: [book] }, false)
  expect(task?.title).toContain("Run history")
  expect(task?.actions).toEqual([{ kind: "link", label: "Continue sample workbook", to: "/workbooks/my%2Fsample" }])
  expect(nextTask(state, { ...overview, workbooks: [{ ...book, status: "complete" }] }, false)?.title).toContain("Export selected")
})

test("the checklist keeps optional setup available without leading with settings", () => {
  const steps = buildSteps(make(["llm_provider"]))
  expect(steps[0].id).toBe("data")
  expect(steps.find(step => step.id === "llm_provider")?.actions).toEqual([])
  expect(steps.find(step => step.id === "data_source")?.actions).toEqual([{ kind: "link", label: "Open data sources", to: "/sources" }])
  expect(buildSteps(make([])).find(step => step.id === "llm_provider")?.actions).toEqual([
    { kind: "link", label: "Open AI provider settings", to: "/settings?tab=providers" }
  ])
})

test("the data step offers an import and the sample, then the sample workbook once it exists", () => {
  const before = buildSteps(make([]))[0].actions
  expect(before).toEqual([
    { kind: "sample", label: "Load sample workbook" },
    { kind: "link", label: "Import a CSV", to: "/companies?import=1" }
  ])
  const after = withRecordProgress(make([], "sample-abc"), overview)
  const resume = buildSteps(after).find(step => !step.done)
  expect(resume?.id).toBe("enrichment")
  expect(resume?.actions).toEqual([{ kind: "link", label: "Continue sample workbook", to: "/workbooks/sample-abc" }])
  expect(buildSteps(make([])).find(step => step.id === "enrichment")?.actions).toEqual([{ kind: "link", label: "Open workbooks", to: "/workbooks" }])
})

test("changes are described for the live region, and unchanged state is silent", () => {
  const a = make(["llm_provider"])
  expect(describeChange(a, a)).toBe("")
  expect(describeChange(a, make(["llm_provider", "data_source"]))).toBe("Enable a data source: done. 2 of 4 done.")
  expect(describeChange(make(["llm_provider", "data_source", "data"]), make(["llm_provider", "data_source", "data", "enrichment"]))).toBe(
    "Setup complete. All steps are done."
  )
  // a step undone is also reported
  expect(describeChange(make(["llm_provider", "data_source"]), a)).toBe("1 of 4 done.")
})

test("the checklist shows until complete or dismissed", () => {
  expect(showChecklist(undefined, false)).toBe(false)
  expect(showChecklist(make([]), false)).toBe(true)
  expect(showChecklist(make([]), true)).toBe(false)
  expect(showChecklist(make(["llm_provider", "data_source", "data", "enrichment"]), false)).toBe(false)
})

class MemoryStorage {
  items = new Map<string, string>()
  getItem(k: string) {
    return this.items.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.items.set(k, v)
  }
  removeItem(k: string) {
    this.items.delete(k)
  }
}

beforeEach(() => writeDismissed(false, new MemoryStorage()))

test("dismissal round-trips through storage and can be undone", () => {
  const storage = new MemoryStorage()
  expect(readDismissed(storage)).toBe(false)
  writeDismissed(true, storage)
  expect(storage.getItem(DISMISS_KEY)).toBe("1")
  expect(readDismissed(storage)).toBe(true)
  writeDismissed(false, storage)
  expect(storage.getItem(DISMISS_KEY)).toBeNull()
  expect(readDismissed(storage)).toBe(false)
})

test("a storage that throws never breaks the page and the dismissal still holds in memory", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked")
    },
    setItem: () => {
      throw new Error("blocked")
    },
    removeItem: () => {
      throw new Error("blocked")
    }
  }
  expect(readDismissed(broken)).toBe(false)
  expect(() => writeDismissed(true, broken)).not.toThrow()
  expect(readDismissed(broken)).toBe(true)
  expect(() => writeDismissed(false, broken)).not.toThrow()
  expect(readDismissed(broken)).toBe(false)
})

test("the sample-loaded announcement describes automatic opening", () => {
  expect(sampleLoadedMessage(true)).toBe("Sample workbook loaded. Opening workbook.")
  expect(sampleLoadedMessage(false)).toBe("Sample workbook already loaded. Opening workbook.")
})
