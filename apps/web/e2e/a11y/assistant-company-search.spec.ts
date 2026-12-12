import { expect, test } from "@playwright/test"
import { companyRecords, onboarding } from "./fixtures/data"
import { externalRequests, installMocks, runAxe } from "./helpers"

const prompt = "Find 50 SaaS companies hiring engineers in London, research them and prepare personalized outreach drafts."
const company = {
  ...companyRecords.records[0],
  fields: {
    name: "Thames Labs", city: "London", industry: "SaaS", why_now: "Hiring a platform engineer",
    why_now_source_url: "https://thames.example/jobs", research_source_url: "https://thames.example/news",
    outreach_draft: "I saw the platform engineering role at Thames Labs. How is the search going?"
  }
}

test("without AI an assistant search uses saved evidence and hands off an editable draft", async ({ page }) => {
  await installMocks(page, "light")
  const writes: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET" && path.startsWith("/api/") && path !== "/api/events/ticket") writes.push(path)
  })
  await page.route("**/api/onboarding", route => route.fulfill({ json: {
    ...onboarding, steps: onboarding.steps.map(step => ({ ...step, done: step.id === "data_source" })), done_count: 1
  } }))
  await page.route(url => url.pathname === "/api/records/company", route => route.fulfill({
    json: { records: [company, ...companyRecords.records.slice(1)], offset: 0, total: companyRecords.total, limit: 100 }
  }))
  await page.route("**/api/records/company/" + company.id, route => route.fulfill({ json: company }))
  await page.goto("/chat")
  const composer = page.getByRole("textbox", { name: "Message OpenGTM" })
  await composer.fill(prompt)
  await composer.press("Enter")
  await expect(page.getByText("1 shown · Limit 50")).toBeVisible()
  await expect(page.getByText("No AI connected · No live lookup")).toBeVisible()
  await expect(page.getByRole("link", { name: "Connect AI" })).toHaveAttribute("href", "/settings?tab=providers")
  await page.getByText("Thames Labs", { exact: true }).click()
  await expect(page.getByRole("link", { name: "Signal source" })).toHaveAttribute("href", company.fields.why_now_source_url)
  await expect(page.getByRole("link", { name: "Research source" })).toHaveAttribute("href", company.fields.research_source_url)
  expect(await runAxe(page)).toEqual([])
  await page.getByRole("link", { name: "Draft outreach" }).click()
  await expect(page).toHaveURL(/\/outreach\?company=.*&workspace=ws-1/)
  const body = page.getByLabel("Body", { exact: true })
  await expect(body).toHaveValue(company.fields.outreach_draft)
  await body.fill("Updated draft")
  expect(writes).toEqual([])
  expect(externalRequests(page)).toEqual([])
})

test("saved details find a named company and prefill only applied filters for manual discovery", async ({ page }) => {
  await installMocks(page, "light")
  await page.route("**/api/onboarding", route => route.fulfill({ json: {
    ...onboarding, steps: onboarding.steps.map(step => ({ ...step, done: step.id === "data_source" })), done_count: 1
  } }))
  await page.route(url => url.pathname === "/api/records/company", route => route.fulfill({
    json: { records: [{ ...company, fields: { name: "Amazon" } }], offset: 0, total: 1, limit: 100 }
  }))
  const writes: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && path !== "/api/events/ticket") writes.push(path)
  })
  await page.goto("/chat")
  const composer = page.getByRole("textbox", { name: "Message OpenGTM" })
  await composer.fill("Find saved details on Amazon and prepare a personalized outreach draft. Do not send.")
  await composer.press("Enter")
  await expect(page.getByRole("list", { name: "Matching companies" })).toContainText("Amazon")
  await expect(page.getByText(/draft from saved details, one at a time/)).toBeVisible()
  await page.getByRole("textbox", { name: "Search saved companies" }).fill("Unsubmitted edits")
  await page.getByRole("link", { name: "Find new companies" }).click()
  await expect(page).toHaveURL(/\/search$/)
  await expect(page.getByRole("textbox", { name: "Company search query" })).toHaveValue("Amazon")
  expect(writes).toEqual([])
})

test("mobile saved searches show partial progress, missing evidence and read-only limits", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await installMocks(page, "dark")
  await page.route("**/api/records/access", route => route.fulfill({ json: { can_write: false } }))
  await page.route(url => url.pathname === "/api/records/company", route => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset"))
    const row = offset === 0 ? companyRecords.records[1] : {
      ...company, fields: { name: company.fields.name, source_url: "javascript:alert(1)" }
    }
    return route.fulfill({ json: { records: [row], offset, total: 2, limit: 1 } })
  })
  await page.goto("/chat")
  await page.getByRole("button", { name: "Saved companies" }).click()
  const search = page.getByRole("textbox", { name: "Search saved companies" })
  await expect(search).toBeFocused()
  await search.fill("Find Thames")
  await search.press("Enter")
  await expect(page.getByText("1 of 2 candidates checked")).toBeVisible()
  await page.getByRole("button", { name: "Check more" }).click()
  await page.getByText("Thames Labs", { exact: true }).click()
  await expect(page.getByText("No source saved.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Draft outreach" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Import a CSV" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Find new companies" })).toHaveAttribute("href", "/search")
  await expect(page.getByRole("link", { name: "Open workbooks" })).toHaveAttribute("href", "/workbooks")
  expect(await search.evaluate(node => node.closest("section")!.scrollWidth)).toBeLessThanOrEqual(320)
  await page.getByRole("button", { name: "Back to chat" }).click()
  await expect(page.getByRole("textbox", { name: "Message OpenGTM" })).toBeFocused()
})

test("configured AI receives company prompts in the standard composer", async ({ page }) => {
  await installMocks(page, "light")
  await page.goto("/chat")
  const composer = page.getByRole("textbox", { name: "Message OpenGTM" })
  await composer.fill(prompt)
  const request = page.waitForRequest("**/api/copilotkit")
  await composer.press("Enter")
  expect((await request).postDataJSON().messages.at(-1).content).toBe(prompt)
})

test("a failed page is retryable and distinct from no saved matches", async ({ page }) => {
  await installMocks(page, "light")
  let attempts = 0
  await page.route(url => url.pathname === "/api/records/company", route => {
    attempts++
    return route.fulfill({ json: { records: [], offset: 0, total: attempts === 1 ? 1 : 0, limit: 100 } })
  })
  await page.goto("/chat")
  await page.getByRole("button", { name: "Saved companies" }).click()
  await expect(page.getByRole("alert")).toContainText("Could not load companies")
  await page.getByRole("button", { name: "Retry" }).click()
  await expect(page.getByText("No companies saved yet.")).toBeVisible()
  const search = page.getByRole("textbox", { name: "Search saved companies" })
  await search.fill("Find SaaS companies in London")
  await search.press("Enter")
  await expect(page.getByText("No saved matches. Try fewer keywords.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Import a CSV" })).toHaveAttribute("href", "/companies?import=1")
})
