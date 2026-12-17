import { expect, test, type Page } from "@playwright/test"
import { workbookDetail, workbookId } from "./fixtures/data"
import { installMocks, runAxe } from "./helpers"

const url = "/workbooks/" + workbookId
const detail = "/api" + url
const cell = (page: Page, row: number, id = "name") =>
  page.locator(`[data-grid-row="${row}"][data-col-id="${id}"]`)

async function openWorkbook(page: Page, { legacy = false, count = 3, running = false } = {}) {
  await installMocks(page, "light")
  const rows = Array.from({ length: count }, (_, i) => {
    const original = workbookDetail.rows[i % workbookDetail.rows.length]
    return { ...original, row_id: legacy ? null : i + 1, lead_id: i + 101,
      lead: { ...original.lead }, data: legacy ? undefined : { ...original.lead } }
  })
  const writes: { method: string; path: string; fields: unknown }[] = []
  const workbook = running ? { ...workbookDetail.workbook, status: "running" } : workbookDetail.workbook
  await page.route(u => u.pathname === detail, route =>
    route.fulfill({ json: { ...workbookDetail, workbook, rows, total_rows: count } }))
  await page.route(u => u.pathname.startsWith(detail + "/rows/") || u.pathname.startsWith(detail + "/leads/"), route => {
    const { pathname: path, searchParams } = new URL(route.request().url())
    if (!legacy) expect(searchParams.get("recompute")).toBe("false")
    const fields = route.request().postDataJSON()
    writes.push({ method: route.request().method(), path, fields })
    const id = Number(path.split("/").pop())
    const row = rows.find(item => legacy ? item.lead_id === id : item.row_id === id)!
    Object.assign(row.data ?? row.lead, fields)
    return route.fulfill({ json: { status: "ok" } })
  })
  await page.goto(url)
  await expect(cell(page, 0)).toBeVisible()
  return { rows, writes }
}

test("Enter commits one field and advances. Escape and unchanged values do not write", async ({ page }) => {
  const { writes } = await openWorkbook(page)
  const first = cell(page, 0)
  const editor = page.getByRole("textbox", { name: "Edit Company" })
  await first.press("Enter")
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue("Northwind Logistics")
  await editor.fill("canceled")
  await editor.press("Escape")
  await expect(first).toBeFocused()
  await first.press("F2")
  await expect(editor).toHaveValue("Northwind Logistics")
  await editor.press("Tab")
  await expect(cell(page, 0, "domain")).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(first).toBeFocused()
  await first.dblclick()
  await expect(editor).toBeFocused()
  await page.keyboard.type("Edited")
  await editor.press("Enter")
  await expect(cell(page, 1)).toBeFocused()
  await expect(first).toHaveText("Edited")
  await page.keyboard.press("Enter")
  await editor.press("Shift+Enter")
  await expect(first).toBeFocused()
  expect(writes).toEqual([{ method: "PATCH", path: detail + "/rows/1", fields: { company: "Edited" } }])
})

test("a failed legacy edit keeps the draft and retries only on request", async ({ page }) => {
  const { writes } = await openWorkbook(page, { legacy: true })
  await page.route("**/leads/101", route => route.fulfill({ status: 503 }), { times: 1 })
  await cell(page, 0).press("F2")
  const editor = page.getByRole("textbox", { name: "Edit Company" })
  await editor.fill("Retry this")
  await editor.press("Tab")
  await expect(editor).toHaveAttribute("aria-invalid", "true")
  await expect(editor).toHaveValue("Retry this")
  await page.getByLabel("Search rows").focus()
  expect(writes).toEqual([])
  await editor.press("Tab")
  await expect(cell(page, 0, "domain")).toBeFocused()
  expect(writes).toEqual([{ method: "PUT", path: detail + "/leads/101", fields: { company: "Retry this" } }])
})

test("IME composition stays in the editor and clicking away saves without taking focus", async ({ page }) => {
  const { writes } = await openWorkbook(page)
  await cell(page, 0).press("Enter")
  const editor = page.getByRole("textbox", { name: "Edit Company" })
  await editor.fill("東京")
  await editor.dispatchEvent("keydown", { key: "Enter", isComposing: true })
  await expect(editor).toBeFocused()
  expect(writes).toEqual([])
  const search = page.getByLabel("Search rows")
  await search.click()
  await expect(cell(page, 0)).toHaveText("東京")
  await expect(search).toBeFocused()
  expect(writes).toHaveLength(1)
})

test("a slow save ignores repeated Enter and preserves focus after clicking away", async ({ page }) => {
  const { writes } = await openWorkbook(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(u => u.pathname === detail + "/rows/1", async route => {
    await pending
    await route.fallback()
  })
  await cell(page, 0).press("Enter")
  const editor = page.getByRole("textbox", { name: "Edit Company" })
  await editor.fill("One change")
  await editor.press("Enter")
  await expect(editor).toHaveAttribute("aria-busy", "true")
  await editor.press("Enter")
  const search = page.getByLabel("Search rows")
  await search.click()
  release()
  await expect(cell(page, 0)).toHaveText("One change")
  await expect(search).toBeFocused()
  expect(writes).toHaveLength(1)
})

test("a polling refresh protects the latest value and keeps the local draft available", async ({ page }) => {
  const { rows, writes } = await openWorkbook(page, { running: true })
  const first = cell(page, 0)
  await first.press("Enter")
  const editor = page.getByRole("textbox", { name: "Edit Company" })
  await editor.fill("Local draft")
  rows[0].data!.company = rows[1].lead.company
  await expect(editor).toHaveAttribute("aria-invalid", "true")
  await editor.press("Enter")
  await expect(editor).toHaveValue("Local draft")
  await editor.press("Tab")
  const discard = first.getByRole("button", { name: "Discard edit" })
  await expect(discard).toBeFocused()
  await discard.press("Enter")
  await expect(first).toBeFocused()
  await expect(first).toHaveText(rows[1].lead.company)
  expect(writes).toEqual([])
})

test.describe("narrow touch editing", () => {
  test.use({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true })

  test("tap to edit and discard a failed write without a keyboard", async ({ page }) => {
    const { writes } = await openWorkbook(page)
    await page.route(u => u.pathname === detail + "/rows/1", route => route.fulfill({ status: 503 }), { times: 1 })
    const first = cell(page, 0)
    await first.tap()
    await first.getByRole("button", { name: "Edit Company" }).tap()
    const editor = first.getByRole("textbox", { name: "Edit Company" })
    await expect(editor).toBeFocused()
    await editor.fill("Discard this")
    await page.getByLabel("Search rows").tap()
    await first.getByRole("button", { name: "Discard edit" }).tap()
    await expect(first).toHaveText("Northwind Logistics")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(writes).toEqual([])
  })
})

test("workbook shortcuts are available in More and focus returns when closed", async ({ page }) => {
  await openWorkbook(page)
  await page.getByRole("button", { name: "More", exact: true }).click()
  const trigger = page.getByRole("button", { name: "More", exact: true })
  await page.getByRole("menuitem", { name: "Shortcuts", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Workbook shortcuts" })
  await expect(dialog.getByText("Enter or F2")).toBeVisible()
  expect((await runAxe(page)).filter(v => v.impact === "critical" || v.impact === "serious")).toEqual([])
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
})

test("page movement and corners keep focus visible across virtual rows", async ({ page }) => {
  await openWorkbook(page, { count: 200 })
  await cell(page, 0).press("PageDown")
  const focused = page.locator("td[data-col-id=name]:focus")
  await expect(focused).not.toHaveAttribute("data-grid-row", "0")
  await expect(focused).toBeInViewport()
  await page.keyboard.press("PageUp")
  await expect(cell(page, 0)).toBeFocused()
  await page.keyboard.press("Control+End")
  await expect(cell(page, 199, "domain")).toBeFocused()
  await expect(cell(page, 199, "domain")).toBeInViewport()
  await page.keyboard.press("Control+Home")
  await expect(page.getByLabel("Select row 1", { exact: true })).toBeFocused()
})

test("Tab wraps across rows in both directions and leaves the final editor", async ({ page }) => {
  const { writes } = await openWorkbook(page, { count: 2 })
  await cell(page, 0, "domain").press("Enter")
  const editor = page.getByRole("textbox", { name: "Edit Domain" })
  await editor.press("Tab")
  const checkbox = page.getByLabel("Select row 2", { exact: true })
  await expect(checkbox).toBeFocused()
  await checkbox.press("Tab")
  await expect(cell(page, 1, "_index")).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(checkbox).toBeFocused()
  await checkbox.press("Shift+Tab")
  await expect(cell(page, 0, "domain")).toBeFocused()
  await cell(page, 1, "domain").press("Enter")
  await editor.fill("edited.example")
  await editor.press("Tab")
  await expect(page.locator("[data-grid-row]:focus-within")).toHaveCount(0)
  await expect(cell(page, 1, "domain")).toContainText("edited.example")
  expect(writes).toEqual([{ method: "PATCH", path: detail + "/rows/2", fields: { website: "edited.example" } }])
})
