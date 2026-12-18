import { expect, test } from "@playwright/test"
import { jobs, signals } from "./fixtures/data"
import { installMocks } from "./helpers"

test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("the workspace stays usable if pre-paint preference scripts fail", async ({ page }) => {
  const errors: Error[] = []
  page.on("pageerror", error => errors.push(error))
  await page.addInitScript(() => localStorage.setItem("opengtm-ui-scale", "110"))
  await page.route(/\/(theme|scale)\.js$/, route => route.abort())
  await page.goto("/analytics")
  await expect(page.locator("#main-content")).toBeVisible()
  await expect(page.locator("html")).toHaveClass(/\blight\b/)
  await expect(page.locator("html")).toHaveAttribute("data-ui-scale", "110")
  expect(errors).toEqual([])
})

test("mobile tasks keep filters, the new task form and playbooks within reach", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto("/agents")
  await page.getByRole("combobox", { name: "Task status" }).selectOption("failed")
  await expect(page.getByText(jobs[2].query, { exact: true })).toBeVisible()
  await expect(page.getByText(jobs[0].query, { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "New", exact: true }).click()
  const input = page.getByRole("textbox", { name: "New collection query" })
  await input.fill("Logistics")
  await page.getByRole("button", { name: "New", exact: true }).click()
  await page.getByRole("button", { name: "Playbooks" }).click()
  await expect(page.getByRole("combobox", { name: "Research playbook" })).toBeVisible()
  await page.getByRole("button", { name: "New", exact: true }).click()
  await expect(input).toHaveValue("Logistics")
})

test("a signal title reveals its full description on demand", async ({ page }) => {
  await page.goto("/signals")
  const item = signals.signals[0]
  await expect(page.getByText(item.description)).toBeHidden()
  await page.getByText(item.title).click()
  await expect(page.getByText(item.description)).toBeVisible()
})

test("workspace creation preserves the draft on conflict", async ({ page }) => {
  await page.route("**/api/workspaces", route => route.request().method() === "POST"
    ? route.fulfill({ status: 409, json: {} }) : route.fallback())
  await page.goto("/agency")
  await page.getByRole("button", { name: "New Workspace" }).click()
  await page.locator("#workspace-name").fill("Logistics")
  await page.getByRole("button", { name: "Create", exact: true }).click()
  await expect(page.getByText(/That workspace name is taken/)).toBeVisible()
  await expect(page.locator("#workspace-name")).toHaveValue("Logistics")
})

test("members can inspect tasks without edit or cleanup controls", async ({ page }) => {
  await page.route("**/api/me/context", route => route.fulfill({
    json: { user_id: "1", workspace_id: "ws-1", role: "member", is_owner: false }
  }))
  await page.goto("/agents")
  await expect(page.getByText(jobs[0].query, { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Clean up" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Actions for task/ })).toHaveCount(0)
  await page.goto("/search")
  await expect(page.getByText(/Starting a search requires editor access/)).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Company search query" })).toBeDisabled()
})

test("failed signal requests never look empty or successful", async ({ page }) => {
  await page.route("**/api/signals?limit=50", route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await page.route("**/api/signals/scan", route => route.fulfill({ status: 403, json: { detail: "Forbidden" } }))
  await page.route("**/api/signals/mark-read", route => route.fulfill({ status: 500, json: {} }))
  await page.goto("/signals")
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText(signals.signals[0].title)).toBeVisible()
  await page.getByRole("button", { name: "Scan Now" }).click()
  await expect(page.getByText(/Could not start the signal scan/)).toBeVisible()
  await expect(page.getByText(/Scan complete/)).toHaveCount(0)
  await page.getByRole("button", { name: "Mark read (1)" }).click()
  await expect(page.getByText(/Could not mark signals as read/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Mark read (1)" })).toBeEnabled()
})

test("signal pagination can retry without losing rows, and the filter changes the scope", async ({ page }) => {
  let failed = false
  await page.route(url => url.pathname === "/api/signals" && url.searchParams.get("limit") === "50", route => {
    const params = new URL(route.request().url()).searchParams
    if (params.has("signal_type")) return route.fulfill({ json: { ...signals, signals: [] } })
    if (!params.has("cursor")) return route.fulfill({ json: { ...signals, next_cursor: "next" } })
    if (!failed) {
      failed = true
      return route.fulfill({ status: 503, json: {} })
    }
    return route.fulfill({ json: { ...signals, next_cursor: "next", signals: [...signals.signals, { ...signals.signals[0], id: "new", title: "More news" }] } })
  })
  await page.goto("/signals")
  await page.getByRole("button", { name: "Load more signals" }).click()
  await expect(page.getByText(signals.signals[0].title)).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("More news")).toBeVisible()
  await expect(page.getByText(signals.signals[0].title)).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Load more signals" })).toHaveCount(0)
  await page.getByRole("combobox", { name: "Signal type" }).click()
  await page.getByRole("option", { name: "Job Change" }).click()
  await expect(page.getByText("No matching signals")).toBeVisible()
  await expect(page.getByText("More news")).toHaveCount(0)
})

test("mobile trend filters stay open through errors and retries", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 724 })
  await page.route("**/api/signals/analytics?days=7", route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await page.goto("/signals")
  await expect(page.getByText(signals.signals[0].title)).toBeVisible()
  await page.getByRole("button", { name: "Trends", exact: true }).click()
  await page.getByRole("combobox", { name: "Signal history period" }).click()
  await page.getByRole("option", { name: "7 days" }).click()
  await page.getByRole("button", { name: "Retry trends" }).click()
  await expect(page.getByText("Daily weighted intent")).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Signal history period" })).toContainText("7 days")
})

test("signals with missing timestamps use offset pagination", async ({ page }) => {
  await page.route(url => url.pathname === "/api/signals" && url.searchParams.get("limit") === "50", route => {
    const params = new URL(route.request().url()).searchParams
    const item = signals.signals[0]
    if (params.get("offset") === "1") {
      return route.fulfill({ json: { ...signals, signals: [{ ...item, id: "older", title: "Older funding event" }] } })
    }
    return route.fulfill({ json: { ...signals, signals: [{ ...item, created_at: null }], next_cursor: "invalid", has_more: true } })
  })
  await page.goto("/signals")
  await page.getByRole("button", { name: "Load more signals" }).click()
  await expect(page.getByText("Older funding event")).toBeVisible()
})

test("a lead outage keeps the task usable and only retries leads", async ({ page }) => {
  await page.route("**/api/jobs/job-1", route => route.fulfill({ json: { ...jobs[0], stages: [] } }))
  await page.route("**/api/jobs/job-1/leads", route => route.fulfill({ json: [{ id: 42, company: "Sample lead" }] }))
  await page.route("**/api/jobs/job-1/leads", route => route.fulfill({ status: 500, json: {} }), { times: 1 })
  await page.goto("/agents/job-1")
  await page.getByRole("button", { name: "More" }).click()
  await expect(page.getByRole("menuitem", { name: "Remove task and keep leads" })).toBeEnabled()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Retry leads" }).click()
  await expect(page.getByRole("link", { name: "Sample lead" })).toHaveAttribute("href", "/leads/42")
})

test("cleanup preserves stored leads on zero-qualified tasks", async ({ page }) => {
  const removed: string[] = []
  await page.route("**/api/jobs", route => route.fulfill({ json: [{ ...jobs[0], leads_found: 0 }, jobs[1]] }))
  await page.route(url => url.pathname.startsWith("/api/jobs/"), route => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const url = new URL(route.request().url())
    removed.push(url.pathname + url.search)
    return route.fulfill({ json: { ok: true, leads_kept: true } })
  })
  await page.goto("/agents")
  await page.getByRole("button", { name: "Clean up" }).click()
  await page.getByRole("menuitem", { name: "Clear tasks with no qualified leads" }).click()
  await page.getByRole("button", { name: "Remove tasks" }).click()
  await expect.poll(() => removed).toEqual(["/api/jobs/job-1?keep_leads=true"])
})

test("a rejected retry and partially successful task cleanup report the actual result", async ({ page }) => {
  await page.route("**/api/jobs/job-3/retry", route => route.fulfill({ status: 409, json: { detail: "Task is already active" } }))
  await page.route("**/api/jobs/*?keep_leads=false", route => route.fulfill(
    route.request().url().includes("job-2") ? { status: 403, json: {} } : { json: { ok: true } }
  ))
  await page.goto("/agents")
  await page.getByRole("button", { name: "Actions for task " + jobs[2].query }).click()
  await page.getByRole("menuitem", { name: "Retry Task" }).click()
  await expect(page.getByText("Task is already active")).toBeVisible()
  await page.getByRole("button", { name: "Clean up" }).click()
  await page.getByRole("menuitem", { name: "Delete everything" }).click()
  await page.getByRole("button", { name: "Delete all tasks" }).click()
  await expect(page.getByText(/Confirmed 2 of 3 task removals/)).toBeVisible()
})

test("detail load can retry, and failed removal keeps the task open", async ({ page }) => {
  let failed = false
  await page.route(url => url.pathname === "/api/jobs/job-1", route => {
    if (route.request().method() === "DELETE") return route.fulfill({ status: 403, json: { detail: "Removal refused" } })
    if (failed) return route.fulfill({ json: { ...jobs[0], stages: [] } })
    failed = true
    return route.fulfill({ status: 503, json: {} })
  })
  await page.goto("/agents/job-1")
  await page.getByRole("button", { name: "Try again" }).click()
  await page.getByRole("button", { name: "More" }).click()
  await page.getByRole("menuitem", { name: "Remove task and keep leads" }).click()
  await expect(page.getByText("Removal refused")).toBeVisible()
  await expect(page.getByRole("heading", { name: jobs[0].query })).toBeVisible()
})
