import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"
import { companyRecords } from "./fixtures/data"

test("a researched company's editable draft keeps its source and only saves on request", async ({ page }) => {
  await installMocks(page, "light")
  const company = companyRecords.records[0]
  const source = "https://northwind.example/research"
  const text = "Can we discuss cold-chain operations?"
  await page.route("**/api/records/company/c1", route => route.fulfill({ json: {
    ...company, fields: { ...company.fields, outreach_draft: text, research_source_url: source, research_checked_at: "2026-11-27" }
  } }))
  await page.route("**/api/records/company/c1/outreach", route => route.fulfill({
    json: { people: 0, with_email: 0, signals: [], activity: [] }
  }))
  await page.route("**/api/me/context", route => route.fulfill({ json: { role: "admin" } }))
  const writes: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && path.startsWith("/api/outreach/")) writes.push(path)
  })
  await page.goto("/companies?record=c1")
  await page.getByRole("link", { name: "Draft outreach" }).click()
  await expect(page.getByLabel("Body", { exact: true })).toHaveValue(text)
  await expect(page.getByRole("link", { name: "Research source" })).toHaveAttribute("href", source)
  await page.getByLabel("Body", { exact: true }).fill("Hi {{name}},\nA < B & C")
  expect(writes).toEqual([])
  await expect(page.getByLabel("Daily limit")).toBeHidden()
  let saved = { id: "draft-1", name: "Northwind introduction", description: "", status: "draft", consent_basis: "",
    updated_at: "2026-11-27T12:00:00+00:00", stats: {}, steps: [{ step_number: 0, subject: "Intro", body_html: "", delay_hours: 0 }] }
  await page.route("**/api/outreach/sequences", route => {
    if (route.request().method() === "POST") {
      saved.description = route.request().postDataJSON().description
      return route.fulfill({ json: { id: saved.id } })
    }
    return route.fulfill({ json: { sequences: [saved] } })
  })
  await page.route("**/api/outreach/sequences/draft-1", route => route.fulfill({ json: saved }))
  await page.route("**/api/outreach/sequences/draft-1/draft", route => {
    expect(route.request().method()).toBe("PUT")
    const body = route.request().postDataJSON()
    expect(body.updated_at).toBe(saved.updated_at)
    saved = { ...saved, steps: body.steps }
    return route.fulfill({ json: { id: saved.id } })
  })
  saved.steps[0].body_html = "<p>Hi {{name}},<br>A &lt; B &amp; C</p>"
  const submitted = page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === "/api/outreach/sequences")
  await page.getByRole("button", { name: "Save draft sequence" }).click()
  const request = await submitted
  expect(request.postDataJSON().consent_basis).toBe("")
  expect(request.postDataJSON().steps[0].body_html).toBe("<p>Hi {{name}},<br>A &lt; B &amp; C</p>")
  expect(request.postDataJSON().description).toContain(source)
  expect(request.headers()["x-workspace-id"]).toBe("ws-1")
  expect(writes).toEqual(["/api/outreach/sequences"])
  await expect(page.getByRole("button", { name: "Activate", exact: true })).toBeDisabled()
  await page.goto("/outreach")
  await page.getByRole("button", { name: /^Northwind introduction/ }).click()
  const description = page.locator("details").filter({ hasText: "Sequence description" })
  await expect(description.locator("p")).toBeHidden()
  await description.locator("summary").click()
  await expect(description.locator("p")).toBeVisible()
  await expect(description.locator("p")).toContainText("Northwind Logistics (c1)")
  await expect(description.locator("p")).toContainText(source)
  await expect(description.getByRole("link")).toHaveCount(0)
  await page.getByRole("button", { name: "Edit draft", exact: true }).click()
  await expect(page.getByLabel("Body", { exact: true })).toHaveValue("Hi {{name}},\nA < B & C")
  await page.getByLabel("Body", { exact: true }).fill("Revised introduction")
  await page.getByRole("button", { name: "Save changes", exact: true }).click()
  // The save checks identity and the current revision before it writes, so wait for the editor to close.
  await expect(page.getByRole("region", { name: "Edit sequence draft" })).toHaveCount(0)
  await expect(page.getByText("Revised introduction", { exact: true })).toBeVisible()
  expect(saved.steps[0].body_html).toBe("<p>Revised introduction</p>")
  expect(writes).toEqual(["/api/outreach/sequences"])
})

test("a sparse company can start an introduction and another workspace or role cannot open it", async ({ page }) => {
  await installMocks(page, "dark")
  const company = companyRecords.records[0]
  let role = "admin"
  let reads = 0
  await page.route("**/api/me/context", route => route.fulfill({ json: { role } }))
  await page.route("**/api/records/company/c1", route => {
    reads++
    return route.fulfill({ json: { ...company, fields: { name: company.fields.name } } })
  })
  await page.goto("/outreach?company=c1&workspace=ws-1")
  await expect(page.getByLabel("Body", { exact: true })).toHaveValue(/right person at Northwind Logistics/)
  await expect(page.getByRole("region", { name: "Draft source" })).toContainText("general introduction")
  await expect(page.getByRole("link", { name: "Research source" })).toHaveCount(0)
  const authorizedReads = reads
  await page.goto("/outreach?company=c1&workspace=ws-other")
  await expect(page.getByRole("alert")).toContainText("original workspace")
  role = "viewer"
  await page.goto("/outreach?company=c1&workspace=ws-1")
  await expect(page.getByRole("alert")).toContainText("administrator")
  await expect(page.getByLabel("Body", { exact: true })).toHaveCount(0)
  expect(reads).toBe(authorizedReads)
})
