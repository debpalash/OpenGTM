import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"
import { companyRecords } from "./fixtures/data"

test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("lead search reaches beyond the loaded page and clears previous selections", async ({ page }) => {
  await page.route(url => url.pathname === "/api/leads" && url.searchParams.get("search") === "harbor",
    route => route.fulfill({ json: [{ id: 501, company: "Harbor East", score: 5 }] }))
  await page.goto("/leads")
  await page.getByRole("checkbox", { name: "Select row 1" }).click()
  await expect(page.getByText("1 selected", { exact: true }).first()).toBeVisible()
  const search = page.getByLabel("Search leads", { exact: true })
  await search.fill("harbor")
  await expect(page.getByText("Harbor East", { exact: true })).toBeVisible()
  await expect(page.getByText("1 selected", { exact: true })).toHaveCount(0)
  await search.clear()
  await expect(page.getByText("Northwind Logistics", { exact: true })).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "Select row 1" })).not.toBeChecked()
})

test("monitoring drops confirmed watches from the selection after a partial failure", async ({ page }) => {
  let count = 0
  await page.route("**/api/watches", route => {
    if (route.request().method() !== "POST") return route.fallback()
    return ++count === 1 ? route.fulfill({ json: { id: "w-10" } }) : route.fulfill({ status: 503, json: {} })
  })
  await page.goto("/companies")
  const first = page.getByRole("checkbox", { name: "Select Northwind Logistics" })
  const second = page.getByRole("checkbox", { name: "Select Globex Software" })
  await first.check()
  await second.check()
  await page.getByRole("region", { name: "Selected records" }).getByRole("button", { name: "More actions" }).click()
  await page.getByRole("menuitem", { name: "Monitor companies" }).click()
  await expect(page.getByText(/Confirmed 1 of 2 watches/)).toBeVisible()
  await expect(first).not.toBeChecked()
  await expect(second).toBeChecked()
})

test("literal all survives reload and Back clears selection across record filters", async ({ page }) => {
  await page.goto("/companies")
  const search = page.getByRole("searchbox", { name: "Search companies" })
  await search.fill("all")
  await expect(page).toHaveURL(/q=all/)
  await page.reload()
  await expect(search).toHaveValue("all")
  await expect(page.getByRole("rowheader", { name: "Northwind Logistics" })).toBeVisible()
  await page.evaluate(() => {
    window.history.pushState(window.history.state, "", "/companies?filter=qualified")
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
  await expect(search).toHaveValue("")
  await page.getByRole("checkbox", { name: "Select Northwind Logistics" }).check()
  const selected = page.getByRole("region", { name: "Selected records" })
  await expect(selected).toBeVisible()
  await page.goBack()
  await expect(search).toHaveValue("all")
  await expect(selected).toHaveCount(0)
})

test("empty record page can return to the first page without losing filters", async ({ page }) => {
  await page.route(url => url.pathname === "/api/records/company" && url.searchParams.get("offset") === "300",
    route => route.fulfill({ json: { ...companyRecords, offset: 300, records: [] } }))
  await page.goto("/companies?filter=qualified&offset=300")
  await page.getByRole("button", { name: "Go to first page" }).click()
  await expect(page).toHaveURL(/\/companies\?filter=qualified$/)
  await expect(page.getByRole("rowheader", { name: "Northwind Logistics" })).toBeVisible()
})

test("a rejected replacement cannot advance import with the previous file", async ({ page }) => {
  await page.goto("/companies?import=1")
  const input = page.getByLabel("Import file")
  const next = page.getByRole("button", { name: "Map columns" })
  await input.setInputFiles({ name: "first.csv", mimeType: "text/csv", buffer: Buffer.from("Name\nFirst") })
  await expect(next).toBeEnabled()
  await input.setInputFiles({ name: "second.csv", mimeType: "text/csv", buffer: Buffer.from([0xff]) })
  await expect(page.getByRole("alert")).toContainText("UTF-8")
  await expect(next).toBeDisabled()
  await expect(page.getByText("first.csv")).toHaveCount(0)
})

test("Clay file review is local until mapping, keeps conflicting fields and requires fresh approval for loss", async ({ page }) => {
  const csv = "Company,Name,Employees,Notes\nAtlas,Atlas Inc,20,private note\nAtlas,Atlas Inc,25,\nDelta,Delta LLC,10,\nZen,Zen LLC,11-50,[object Object]"
  const calls: string[] = []
  const columns = [
    ["Company", "company.name"], ["Name", "company.name"],
    ["Employees", "company.employee_count_exact"], ["Notes", "company.Notes"]
  ]
  await page.route(url => url.pathname.startsWith("/api/record-imports"), route => {
    const action = route.request().url().split("/").pop()!
    calls.push(action)
    const body = route.request().postDataJSON()
    expect(body.csv).toBe(csv)
    if (action === "inspect") return route.fulfill({ json: {
      record_type: "company", rows: 4,
      columns: columns.map(([name, target]) => ({
        name, target, match: name === "Notes" ? "custom" : "matched", precision_sensitive: false, samples: []
      }))
    } })
    expect(body.mapping).toEqual({
      Company: "company.name", Name: "company.source_Name", Employees: "company.company_size", Notes: ""
    })
    return route.fulfill({ json: {
      preview: action === "preview", replayed: false, total: 4, imported: 4, rejected: 0,
      mapping: body.mapping, warnings: [],
      rows: ["private-1", "private-1", "private-2", "private-3"].map((id, i) => ({ row: i + 1, status: "accepted", id }))
    } })
  })
  await page.goto("/companies?import=1")
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Import file").setInputFiles({
    name: "clay.csv", mimeType: "text/csv", buffer: Buffer.from(csv)
  })
  await expect(dialog.getByText(/File check · 4 rows · 4 columns/)).toBeVisible()
  await expect(dialog.getByText(/1 possible export error/)).toBeVisible()
  expect(calls).toEqual([])
  await dialog.getByRole("button", { name: "Map columns" }).click()
  const validate = dialog.getByRole("button", { name: "Validate rows" })
  await expect(validate).toBeDisabled()
  await dialog.getByRole("button", { name: "Keep Name as custom" }).click()
  await dialog.getByRole("button", { name: "Use company size" }).click()
  await dialog.getByRole("button", { name: "Skip Notes" }).click()
  await validate.click()
  await expect(dialog.getByText(/Skipped columns contain 2 nonempty cells: Notes/)).toBeVisible()
  await expect(dialog.getByText(/4 accepted rows point to 3 distinct records/)).toBeVisible()
  const commit = dialog.getByRole("button", { name: "Import 4 rows" })
  await expect(commit).toBeDisabled()
  const download = page.waitForEvent("download")
  await dialog.getByRole("button", { name: "Download migration review" }).click()
  const file = await download
  const chunks: Buffer[] = []
  for await (const chunk of await file.createReadStream()) chunks.push(chunk)
  const contents = Buffer.concat(chunks).toString()
  expect(JSON.parse(contents)).toMatchObject({ stage: "preview", rows_sharing_a_record: [[1, 2]], skipped_values: 2 })
  expect(contents).not.toMatch(/private|Atlas|clay\.csv/)
  const approve = dialog.getByRole("checkbox", { name: /I reviewed/ })
  await approve.check()
  await expect(commit).toBeEnabled()
  await dialog.getByRole("button", { name: "Back", exact: true }).click()
  await validate.click()
  await expect(approve).not.toBeChecked()
  await expect(commit).toBeDisabled()
  expect(calls).toEqual(["inspect", "preview", "preview"])
  await approve.check()
  await commit.click()
  await expect(dialog.getByText("Import complete", { exact: true })).toBeVisible()
  expect(calls).toEqual(["inspect", "preview", "preview", "record-imports"])
})

test("an import refusal only clears recovery when no earlier write was uncertain", async ({ page }) => {
  await page.route("**/api/record-imports/inspect", route => route.fulfill({ json: {
    record_type: "company", rows: 1,
    columns: [{ name: "Domain", target: "company.domain", match: "matched", precision_sensitive: false, samples: [] }]
  } }))
  await page.route("**/api/record-imports/preview", route => route.fulfill({ json: {
    preview: true, replayed: false, total: 1, imported: 1, rejected: 0,
    mapping: { Domain: "company.domain" }, warnings: [], rows: [{ row: 1, status: "accepted", id: "c1" }]
  } }))
  const keys: string[] = []
  await page.route("**/api/record-imports", route => {
    keys.push(route.request().postDataJSON().idempotency_key)
    return route.fulfill({ status: keys.length === 2 ? 503 : 422, json: { detail: "Import failed" } })
  })
  await page.goto("/companies?import=1")
  await page.getByLabel("Import file").setInputFiles({
    name: "example.csv", mimeType: "text/csv", buffer: Buffer.from("Domain\nexample.com")
  })
  await page.getByRole("button", { name: "Map columns" }).click()
  await page.getByRole("button", { name: "Validate rows" }).click()
  const commit = page.getByRole("button", { name: "Import 1 row" })
  const recovery = page.getByRole("button", { name: "Check batch status" })
  await commit.click()
  await expect(page.getByRole("alert")).toHaveText("Import failed")
  await expect(recovery).toHaveCount(0)
  await commit.click()
  await expect(recovery).toBeEnabled()
  await commit.click()
  await expect(recovery).toBeEnabled()
  expect(keys).toEqual([keys[0], keys[0], keys[0]])
})
