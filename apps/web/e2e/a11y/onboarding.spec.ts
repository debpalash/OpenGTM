import { expect, test } from "@playwright/test"
import { companyRecords, me, onboarding, personRecords, workbookId, workspace } from "./fixtures/data"
import { externalRequests, installMocks, runAxe } from "./helpers"

const emptySummary = {
  companies: 0, people: 0, people_with_email: 0, verified_emails: 0, companies_needing_domain: 0,
  running_workbooks: 0, failed_workbooks: 0, workbooks: [], imports: [], sampled_at: "2026-10-20T09:00:00Z"
}

test("a verified workspace opens without a first-admin status request", async ({ page }) => {
  await installMocks(page, "light")
  // The fixture server has no event stream. A failed SSE connection would
  // independently probe connectivity at the same URL after sign-in.
  await page.addInitScript(() => {
    Object.defineProperty(window, "EventSource", { value: class extends EventTarget { close() {} } })
  })
  const checks: string[] = []
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/auth/setup/status") checks.push(request.url())
  })
  await page.goto("/overview")
  await expect(page.getByRole("region", { name: "Get started" })).toBeVisible()
  expect(checks).toEqual([])
})

test("an unverified token still checks for first-admin setup", async ({ page }) => {
  await installMocks(page, "light")
  await page.route("**/auth/me", route => route.fulfill({ status: 403, json: {} }))
  await page.route("**/auth/setup/status", route => route.fulfill({ json: { setup_required: true, token_required: true } }))
  await page.goto("/overview")
  await expect(page).toHaveURL(/\/setup$/)
  await expect(page.getByLabel("Setup token")).toBeVisible()
})

// The first-run checklist on /overview: a labelled region with a list of four steps, progress as text,
// keyboard-operable controls, a polite live region, and a dismissal that survives a reload.
for (const theme of ["light", "dark"] as const) {
  test(`get started checklist is accessible and dismissible (${theme})`, async ({ page }) => {
    await installMocks(page, theme)
    await page.route("**/api/records/summary", route => route.fulfill({ json: emptySummary }))
    await page.goto("/overview")
    const card = page.getByRole("region", { name: "Get started" })
    await expect(card).toBeVisible()
    await expect(card.getByText("2 of 4 done")).toBeVisible()
    await expect(card.getByRole("listitem")).toHaveCount(1)
    const expand = card.getByRole("button", { name: /Show all setup steps/ })
    await expect(expand).toHaveAttribute("aria-expanded", "false")
    await expand.focus()
    await page.keyboard.press("Enter")
    await expect(card.getByRole("button", { name: /Show next setup step/ })).toHaveAttribute("aria-expanded", "true")
    await expect(card.getByRole("listitem")).toHaveCount(4)
    await expect(card.getByRole("listitem").filter({ hasText: /\u2014 Done/ })).toHaveCount(2)
    await expect(card.getByRole("listitem").filter({ hasText: /\u2014 To do/ })).toHaveCount(2)
    await expect(card.getByRole("link", { name: "Import a CSV" })).toHaveAttribute("href", "/companies?import=1")
    await expect(card.getByRole("button", { name: "Load sample workbook" })).toBeVisible()
    await expect(page.locator('[role="status"][aria-live="polite"]').first()).toBeAttached()

    const serious = (await runAxe(page)).filter((v) => v.impact === "serious" || v.impact === "critical")
    expect(serious).toEqual([])

    // every target is at least 24 CSS px
    for (const box of await card.locator("a, button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))) {
      expect(box.height).toBeGreaterThanOrEqual(24)
      expect(box.width).toBeGreaterThanOrEqual(24)
    }

    await card.getByRole("button", { name: "Dismiss" }).focus()
    await page.keyboard.press("Enter")
    await expect(card).toHaveCount(0)
    await page.reload()
    await expect(page.locator("#main-content")).toBeVisible()
    await page.waitForLoadState("networkidle")
    await expect(page.getByRole("region", { name: "Get started" })).toHaveCount(0)
  })
}

test.describe("first company without provider credentials", () => {
  test.beforeEach(async ({ page }) => {
    await installMocks(page, "light")
    await page.route("**/api/onboarding", route => route.fulfill({ json: {
      ...onboarding, steps: onboarding.steps.map(step => ({ ...step, done: false })), done_count: 0
    } }))
    await page.route("**/api/records/summary", route => route.fulfill({ json: emptySummary }))
  })

  for (const width of [320, 390, 1440]) test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 720 }, hasTouch: width < 500, isMobile: width < 500 })
    test("one click opens the sample without starting a run", async ({ page }, info) => {
      const writes: string[] = []
      page.on("request", request => {
        const path = new URL(request.url()).pathname
        if (request.method() === "POST" && /\/api\/(onboarding|workbooks|workspaces)\//.test(path)) writes.push(path)
      })
      await page.route("**/api/onboarding/sample", route => route.fulfill({
        status: 201, json: { workbook_id: workbookId, name: "Sample", created: true }
      }))
      await page.goto("/overview")
      const sample = page.getByRole("button", { name: "Load sample workbook" })
      const preview = page.getByRole("table", { name: "Sample workbook preview" })
      await expect(preview.getByRole("rowheader").first()).toHaveAccessibleName("Stripe")
      await expect(preview.getByText("stripe.com")).toBeVisible()
      await expect(page.getByText("No workbooks yet")).toBeHidden()
      const demo = page.getByRole("button", { name: "Install demo", exact: true })
      await expect(demo).toBeInViewport({ ratio: 1 })
      await expect(page.getByText(/separate workspace/i)).toBeVisible()
      await expect(sample).toBeInViewport({ ratio: 1 })
      const upload = page.getByRole("link", { name: "Import a CSV" })
      await expect(upload).toBeInViewport({ ratio: 1 })
      if (width < 500) {
        for (const action of [demo, sample, upload]) {
          expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await info.attach("First visit", { body: await page.screenshot(), contentType: "image/png" })
      if (width < 500) await sample.tap()
      else await sample.click()
      await expect(page).toHaveURL(`/workbooks/${workbookId}`)
      await expect(page.getByLabel("Select row 1", { exact: true })).toBeVisible()
      expect(writes).toEqual(["/api/onboarding/sample"])
    })
  })

  for (const installed of [false, true]) {
    test(`${installed ? "reopen" : "install"} the personal demo and edit a sourced draft without a run or send`, async ({ page }) => {
      if (!installed) await page.setViewportSize({ width: 320, height: 720 })
      const demo = { id: "demo100-personal", name: "Global 100 demo", owner_id: me.id, slug: "example" }
      const other = { ...demo, id: "demo100-shared", owner_id: me.id + 1 }
      const source = "https://www.aboutamazon.com/what-we-do"
      const draft = "Which team checks partner identities before an AWS marketplace handoff?"
      const id = installed ? "previous-account" : "new-account"
      const amazon = {
        ...companyRecords.records[0], id, company_id: id,
        fields: { name: "Amazon", domain: "amazon.com", research_source_url: source, outreach_draft: draft }
      }
      let created = installed
      const writes: string[] = []
      const reads: string[] = []
      page.on("request", request => {
        const path = new URL(request.url()).pathname
        if (path.startsWith("/api/records/company")) reads.push(request.headers()["x-workspace-id"])
        if (request.method() !== "GET" && path.startsWith("/api/") && path !== "/api/events/ticket") writes.push(path)
      })
      await page.route("**/api/workspaces", route => route.fulfill({ json: {
        workspaces: created ? [workspace, other, demo] : [workspace, other], active_id: workspace.id
      } }))
      await page.route("**/api/workspaces/demo/global-100", route => {
        created = true
        return route.fulfill({ json: { id: demo.id } })
      })
      await page.route("**/api/me/context", route => route.fulfill({ json: { role: "admin" } }))
      await page.route(url => url.pathname === "/api/records/company", route => route.fulfill({ json: {
        ...companyRecords, records: [companyRecords.records[1], amazon], total: 2
      } }))
      await page.route(`**/api/records/company/${id}`, route => route.fulfill({ json: amazon }))
      await page.route(`**/api/records/company/${id}/outreach`, route => route.fulfill({
        json: { people: 0, with_email: 0, signals: [], activity: [] }
      }))
      await page.goto("/overview")
      const guide = page.getByRole("region", { name: "Get started" })
      await expect(guide.getByRole("link", { name: "Source: About Amazon" })).toHaveAttribute("href", source)
      expect(writes).toEqual([])
      expect(reads).toEqual([])
      await guide.getByRole("button", { name: installed ? "Open demo" : "Install demo", exact: true }).press("Enter")
      await expect(page).toHaveURL(`/companies?record=${id}`)
      await page.getByText("Outreach brief", { exact: true }).click()
      await expect(page.getByRole("link", { name: "Research source" })).toHaveAttribute("href", source)
      await page.getByRole("link", { name: "Draft outreach" }).click()
      await expect(page).toHaveURL(`/outreach?company=${id}&workspace=${demo.id}`)
      await expect(page.getByRole("link", { name: "Research source" })).toHaveAttribute("href", source)
      const body = page.getByLabel("Body", { exact: true })
      await expect(body).toHaveValue(draft)
      await body.fill("An unsaved edit")
      expect(new Set(reads)).toEqual(new Set([demo.id]))
      expect(writes).toEqual(installed
        ? ["/api/workspaces/switch"]
        : ["/api/workspaces/demo/global-100", "/api/workspaces/switch"])
      expect(externalRequests(page)).toEqual([])
    })
  }

  test("an in-flight install is shared with the menu and cannot interrupt a CSV import", async ({ page }) => {
    const { promise: pending, resolve: finish } = Promise.withResolvers<void>()
    const switched: string[] = []
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/workspaces/switch") switched.push(request.url())
    })
    await page.route("**/api/workspaces/demo/global-100", async route => {
      await pending
      await route.fulfill({ json: { id: "demo100-late" } })
    })
    await page.goto("/overview")
    const request = page.waitForRequest("**/api/workspaces/demo/global-100")
    await page.getByRole("button", { name: "Install demo", exact: true }).click()
    await request
    await page.getByRole("button", { name: "Demo and Overview options" }).press("Enter")
    await expect(page.getByRole("button", { name: "Install Global 100 demo" })).toBeDisabled()
    await page.keyboard.press("Escape")
    await page.getByRole("link", { name: "Import a CSV" }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
    const response = page.waitForResponse("**/api/workspaces/demo/global-100")
    finish()
    await (await response).finished()
    await page.waitForLoadState("networkidle")
    expect(switched).toEqual([])
    await expect(page.getByRole("dialog")).toBeVisible()
  })

  for (const [collection, records] of [["companies", companyRecords], ["people", personRecords]] as const) {
    test(`a CSV of ${collection} leads to a saved-list action without a provider`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 })
      const writes: string[] = []
      page.on("request", request => {
        const path = new URL(request.url()).pathname
        if (request.method() !== "GET" && path.startsWith("/api/") && path !== "/api/events/ticket") writes.push(path)
      })
      // The server's four setup flags can all be false after importing shared records.
      await page.route("**/api/records/summary", route => route.fulfill({ json: {
        ...emptySummary, [collection]: records.total,
        imports: [{ source: "import:targets", imported: records.total, rejected: 0, created_at: emptySummary.sampled_at }]
      } }))
      await page.goto("/overview")
      const card = page.getByRole("region", { name: "Get started" })
      await expect(card.getByText("1 of 4 done")).toBeVisible()
      await expect(card.getByText(/Create audience/)).toBeVisible()
      await expect(card.getByRole("link")).toHaveCount(1)
      await expect(card.getByRole("button", { name: "Load sample workbook" })).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
      await card.getByRole("link", { name: `Review ${collection}` }).click()
      await expect(page).toHaveURL(`/${collection}?sort=updated`)
      await page.getByRole("checkbox", { name: `Select ${records.records[0].fields.name}`, exact: true }).check()
      await page.getByRole("region", { name: "Selected records" }).getByRole("button", { name: "More actions" }).click()
      await expect(page.getByRole("menuitem", { name: "Create audience" })).toBeVisible()
      expect(writes).toEqual([])
      expect(externalRequests(page)).toEqual([])
    })
  }

  test("the next step reopens a loaded sample without requiring an AI provider", async ({ page }) => {
    await page.route("**/api/onboarding", route => route.fulfill({ json: {
      ...onboarding, sample_workbook_id: workbookId, done_count: 1,
      steps: onboarding.steps.map(step => ({ ...step, done: step.id === "data" }))
    } }))
    await page.goto("/overview")
    const card = page.getByRole("region", { name: "Get started" })
    const resume = card.getByRole("link", { name: "Continue sample workbook" })
    await expect(card.getByText(/Export selected/)).toBeVisible()
    await expect(resume).toHaveAttribute("href", `/workbooks/${workbookId}`)
    await expect(card.getByRole("table")).toHaveCount(0)
    await expect(card.getByRole("button", { name: /open Amazon/i })).toHaveCount(0)
    await resume.click()
    await expect(page).toHaveURL(`/workbooks/${workbookId}`)
  })

  test("a failed sample can be retried and opens the existing workbook", async ({ page }) => {
    let attempts = 0
    await page.route("**/api/onboarding/sample", route => ++attempts === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: { workbook_id: workbookId, name: "Sample", created: false } }))
    await page.goto("/overview")
    const sample = page.getByRole("button", { name: "Load sample workbook" })
    await sample.click()
    await expect(page.getByRole("alert").filter({ hasText: "503" })).toBeVisible()
    await sample.click()
    await expect(page).toHaveURL(`/workbooks/${workbookId}`)
    expect(attempts).toBe(2)
  })

  test("read-only members see the overview without write shortcuts", async ({ page }) => {
    await page.route("**/api/records/access", route => route.fulfill({ json: { can_write: false } }))
    await page.goto("/overview")
    await expect(page.getByText("No workbooks yet")).toBeVisible()
    await expect(page.getByRole("region", { name: "Get started" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Import records" })).toHaveCount(0)
  })

  test("a late sample response leaves a CSV import in place", async ({ page }) => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    await page.route("**/api/onboarding/sample", async route => {
      await pending
      await route.fulfill({ json: { workbook_id: workbookId, name: "Sample", created: true } })
    })
    await page.goto("/overview")
    const request = page.waitForRequest("**/api/onboarding/sample")
    const sample = page.getByRole("button", { name: "Load sample workbook" })
    await sample.click()
    await request
    await expect(sample).toBeDisabled()
    await page.getByRole("link", { name: "Import a CSV" }).click()
    await expect(page.getByRole("dialog")).toBeVisible()
    const response = page.waitForResponse("**/api/onboarding/sample")
    finish()
    await (await response).finished()
    await page.waitForLoadState("networkidle")
    await expect(page.getByRole("dialog")).toBeVisible()
    await expect(page).toHaveURL(/\/companies/)
  })
})
