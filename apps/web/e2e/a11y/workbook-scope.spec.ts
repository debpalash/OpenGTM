import { expect, test } from "@playwright/test"
import { workbookCost, workbookDetail, workbookId } from "./fixtures/data"
import { installMocks } from "./helpers"

const url = "/workbooks/" + workbookId
const detail = "/api" + url

test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("cross-page selections reflect all matching rows and clear on search", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => {
    const next = new URL(route.request().url()).searchParams.get("cursor") === "second"
    return route.fulfill({ json: {
      ...workbookDetail, page: next ? 2 : 1, total_rows: 1001, has_more: !next,
      next_cursor: next ? null : "second", rows: [workbookDetail.rows[next ? 1 : 0]]
    } })
  })
  await page.goto(url)
  await page.getByLabel("Select row 1", { exact: true }).check()
  await page.getByRole("button", { name: "Next workbook page" }).click()
  const second = page.getByLabel("Select row 2", { exact: true })
  await expect(second).not.toBeChecked()
  await page.getByRole("button", { name: "Select all 1001 matching rows" }).click()
  await expect(second).toBeChecked()
  await expect(second).toBeDisabled()
  await page.getByRole("button", { name: "Previous workbook page" }).click()
  await expect(page.getByLabel("Select row 1", { exact: true })).toBeChecked()
  await page.getByLabel("Search rows").fill("Northwind")
  await expect(page.getByRole("region", { name: "Selected workbook rows" })).toHaveCount(0)
  await expect(page.getByLabel("Select row 1", { exact: true })).not.toBeChecked()
})

test("legacy pagination advances without a cursor and Tab leaves the last grid cell", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => {
    const next = new URL(route.request().url()).searchParams.get("page") === "2"
    const row = workbookDetail.rows[next ? 1 : 0]
    return route.fulfill({ json: {
      ...workbookDetail, page: next ? 2 : 1, total_rows: 1001, has_more: !next,
      next_cursor: null, rows: [{ ...row, row_id: null }]
    } })
  })
  await page.goto(url)
  await page.getByRole("button", { name: "Next workbook page" }).click()
  await expect(page.getByLabel("Select row 2", { exact: true })).toBeVisible()
  const last = page.locator('[data-grid-row="0"][data-grid-column]').last()
  await last.focus()
  await page.keyboard.press("Tab")
  await expect(page.locator("[data-grid-row]:focus-within")).toHaveCount(0)
})

test("saving filters clears prior selections and restores the keyboard entry cell", async ({ page }) => {
  const view = { id: "v1", name: "EU prospects", workbook_id: workbookId, config: { filters: [], sort: [], hidden_columns: [] } }
  await page.route("**/views", route => route.fulfill({ json: { views: [view], total: 1 } }))
  await page.route("**/views/v1", route => {
    view.config = route.request().postDataJSON().config
    return route.fulfill({ json: view })
  })
  await page.goto(url)
  await page.getByRole("button", { name: "All rows", exact: true }).click()
  await page.getByRole("menuitem", { name: view.name }).click()
  await page.getByLabel("Select row 2", { exact: true }).check()
  await page.getByRole("button", { name: "Filter", exact: true }).click()
  await page.getByRole("button", { name: "Add filter" }).click()
  await page.getByLabel("Filter 1 value").fill("Northwind")
  await page.getByRole("button", { name: "Apply & save" }).click()
  await expect(page.getByRole("button", { name: "1 filter" })).toBeVisible()
  await expect(page.getByLabel("Select row 2", { exact: true })).not.toBeChecked()
  await expect(page.locator('[data-grid-row="0"][data-grid-column="2"]')).toHaveAttribute("tabindex", "0")
})

test("cost control uses remaining headroom including reservations and keeps fractional limits", async ({ page }) => {
  let limit = 0.25
  await page.route("**/budget", route => {
    limit = route.request().postDataJSON().max_usd
    return route.fulfill({ json: { budget_max_usd: limit, budget_spent_usd: 0.1 } })
  })
  await page.route("**/cost", route => route.fulfill({ json: {
    ...workbookCost, unlimited: false, budget_max_usd: limit, budget_spent_usd: 0.1, reserved_usd: 0.15, remaining_usd: limit - 0.25
  } }))
  await page.goto(url)
  await expect(page.getByRole("button", { name: /Open cost settings.*Limit reached/ })).toContainText("/ 0.25")
  await page.getByRole("button", { name: /Open cost settings/ }).click()
  await page.getByLabel(/Spend ceiling/).fill("0.75")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByText("Budget updated")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: /Open cost settings/ })).toContainText("/ 0.75")
})
