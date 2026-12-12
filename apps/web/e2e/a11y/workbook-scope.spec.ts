import { expect, test } from "@playwright/test"
import { runEstimate, workbookCost, workbookDetail, workbookId } from "./fixtures/data"
import { installMocks } from "./helpers"

const url = "/workbooks/" + workbookId
const detail = "/api" + url

test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("an empty search offers a way back to the data", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => {
    const searching = new URL(route.request().url()).searchParams.has("search")
    return route.fulfill({ json: searching
      ? { ...workbookDetail, query_total_rows: 0, rows: [] }
      : workbookDetail })
  })
  await page.goto(url)
  await page.getByLabel("Search rows").fill("no match")
  await expect(page.getByText("No matching rows", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear search", exact: true }).click()
  await expect(page.getByLabel("Search rows")).toHaveValue("")
  await expect(page.getByRole("button", { name: "Preview Northwind Logistics" })).toBeVisible()
})

test("a single result has a clear preview label and no browsing hints", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
    ...workbookDetail, query_total_rows: 1, rows: workbookDetail.rows.slice(0, 1)
  } }))
  await page.goto(url)
  await page.getByRole("button", { name: "Preview Northwind Logistics", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("button", { name: "Close preview" })).toBeVisible()
  await expect(dialog.getByRole("button", { name: /^(Next|Previous) item$/ })).toHaveCount(0)
  await expect(dialog).not.toContainText("browse")
})

test("an untouched cell stays empty, and only queued work shows as pending", async ({ page }) => {
  const columns = [
    { ...workbookDetail.workbook.columns_config[0], width: 160 },
    { id: "email", name: "Email", type: "waterfall", width: 140 }
  ]
  await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
    ...workbookDetail, workbook: { ...workbookDetail.workbook, columns_config: columns },
    rows: workbookDetail.rows.map((row, i) => i === 1
      ? { ...row, enrichments: { email: { value: null, status: "pending" } } } : row)
  } }))
  await page.goto(url)
  await expect(page.locator('[data-grid-row="1"] [aria-label="Pending"]')).toHaveCount(1)
  await expect(page.locator('[data-grid-row="0"] [aria-label="Pending"]')).toHaveCount(0)
  const label = page.getByRole("button", { name: "Sort Company" }).locator("span")
  await expect(label).toBeVisible()
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test.describe("workbook preview on a narrow screen", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } })
  test("tap a record, browse the sorted rows, and return to the previewed cell", async ({ page }) => {
    await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
      ...workbookDetail,
      rows: workbookDetail.rows.map(row => ({ ...row, lead: {}, data: row.lead }))
    } }))
    await page.goto(url)
    await page.getByRole("button", { name: "Sort Company" }).tap()
    const first = page.locator('[data-grid-row="0"][data-col-id="_identity"]')
    await expect(page.getByRole("columnheader", { name: "Preview", exact: true })).toBeVisible()
    expect((await first.boundingBox())!.width).toBeLessThan(90)
    await expect(page.locator('[data-grid-row="0"][data-col-id="name"]')).toContainText("Globex Software")
    await first.getByRole("button", { name: "Preview Globex Software" }).tap()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toHaveAccessibleName("Globex Software")
    await dialog.getByRole("button", { name: "Next item" }).tap()
    await expect(dialog).toHaveAccessibleName("Initech Health")
    await dialog.getByRole("button", { name: "Close preview" }).tap()
    const second = page.locator('[data-grid-row="1"][data-col-id="_identity"]')
    await expect(second).toBeFocused()
    await expect(page.getByRole("region", { name: "Selected workbook rows" })).toHaveCount(0)
    await page.keyboard.press("Space")
    await expect(dialog).toHaveAccessibleName("Initech Health")
    await page.keyboard.press("Escape")
    await expect(second).toBeFocused()
    await page.keyboard.press("ArrowRight")
    const company = page.locator('[data-grid-row="1"][data-col-id="name"]')
    await expect(company).toBeFocused()
    await expect(company).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press("ArrowLeft")
    await expect(second).toBeInViewport({ ratio: 0.99 })
  })
})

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

test("one row uses singular grid, selection and cost labels", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
    ...workbookDetail, total_rows: 1, rows: workbookDetail.rows.slice(0, 1)
  } }))
  await page.route("**/run/estimate*", route => route.fulfill({ json: { ...runEstimate, rows: 1 } }))
  await page.goto(url)
  await expect(page.getByRole("grid").locator("caption")).toContainText("1 row loaded on this page, 1 matching row.")
  await expect(page.getByRole("button", { name: /Open cost settings/ })).toHaveAccessibleName(/\(1 row\)/)
  await page.getByLabel("Select row 1", { exact: true }).check()
  await expect(page.getByText("1 row selected", { exact: false })).toBeVisible()
  await page.getByRole("button", { name: "Delete selected" }).click()
  await expect(page.getByRole("alertdialog", { name: "Delete 1 workbook row?" })).toBeVisible()
})

test("cost control uses remaining headroom including reservations and keeps fractional limits", async ({ page }) => {
  let limit = 0.25
  await page.route("**/budget", route => {
    limit = route.request().postDataJSON().max_usd
    return route.fulfill({ json: { budget_max_usd: limit, budget_spent_usd: 0.1 } })
  })
  await page.route("**/cost", route => route.fulfill({ json: {
    ...workbookCost, unlimited: false, ceiling_is_default: true, budget_max_usd: limit, budget_spent_usd: 0.1, reserved_usd: 0.15, remaining_usd: limit - 0.25
  } }))
  await page.goto(url)
  await expect(page.getByRole("button", { name: /Open cost settings.*Limit reached/ })).toContainText("/ 0.25")
  await page.getByRole("button", { name: /Open cost settings/ }).click()
  await expect(page.getByText(/Unpriced providers and other charges can exceed this limit/)).toBeVisible()
  await page.getByLabel(/Spend ceiling/).fill("0.75")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByText("Budget updated")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: /Open cost settings/ })).toContainText("/ 0.75")
})

test("one Tab from the heading offers a shortcut past all column controls", async ({ page }) => {
  await page.goto(url)
  const heading = page.getByRole("heading", { level: 1, name: workbookDetail.workbook.name })
  const skip = page.getByRole("link", { name: "Skip to first row" })
  await heading.focus()
  await expect(skip).not.toBeInViewport()
  await page.keyboard.press("Tab")
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Enter")
  await expect(page.locator('[data-grid-row="0"][data-col-id="_identity"]')).toBeFocused()
  await expect(skip).not.toBeInViewport()
  await page.keyboard.press("ArrowRight")
  await expect(page.locator('[data-grid-row="0"][data-col-id="name"]')).toBeFocused()
})
