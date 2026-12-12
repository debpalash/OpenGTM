import { expect, test } from "@playwright/test"
import { onboarding, workbookId } from "./fixtures/data"
import { installMocks, runAxe } from "./helpers"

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
    await page.route("**/api/records/summary", route => route.fulfill({ json: {
      companies: 0, people: 0, people_with_email: 0, verified_emails: 0, companies_needing_domain: 0,
      running_workbooks: 0, failed_workbooks: 0, workbooks: [], imports: [], sampled_at: "2026-10-20T09:00:00Z"
    } }))
  })

  for (const width of [320, 390, 1440]) test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 720 }, hasTouch: width < 500, isMobile: width < 500 })
    test("one click opens the sample without starting a run", async ({ page }, info) => {
      const writes: string[] = []
      page.on("request", request => {
        const path = new URL(request.url()).pathname
        if (request.method() === "POST" && /\/api\/(onboarding|workbooks)\//.test(path)) writes.push(path)
      })
      await page.route("**/api/onboarding/sample", route => route.fulfill({
        status: 201, json: { workbook_id: workbookId, name: "Sample", created: true }
      }))
      await page.goto("/overview")
      const sample = page.getByRole("button", { name: "Load sample workbook" })
      const preview = page.getByRole("table", { name: "Sample workbook preview" })
      await expect(preview.getByRole("rowheader").first()).toHaveAccessibleName("Stripe")
      await expect(preview.getByText("stripe.com")).toBeVisible()
      await expect(page.getByText("No API key needed.")).toBeVisible()
      await expect(page.getByText("No workbooks yet")).toBeHidden()
      await expect(sample).toBeInViewport({ ratio: 1 })
      const upload = page.getByRole("link", { name: "Import a CSV" })
      await expect(upload).toBeInViewport({ ratio: 1 })
      if (width < 500) {
        for (const action of [sample, upload]) {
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

  test("the next step reopens a loaded sample without requiring an AI provider", async ({ page }) => {
    await page.route("**/api/onboarding", route => route.fulfill({ json: {
      ...onboarding, sample_workbook_id: workbookId, done_count: 2,
      steps: onboarding.steps.map(step => ({ ...step, done: ["data", "data_source"].includes(step.id) }))
    } }))
    await page.goto("/overview")
    const card = page.getByRole("region", { name: "Get started" })
    const resume = card.getByRole("link", { name: "Continue sample workbook" })
    await expect(resume).toHaveAttribute("href", `/workbooks/${workbookId}`)
    await expect(card.getByRole("table")).toHaveCount(0)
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
