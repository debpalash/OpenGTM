import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { workbookDetail, workbookId } from "./fixtures/data"
import { installMocks } from "./helpers"

const url = "/workbooks/" + workbookId
const detail = "/api" + url
const columns = [
  { id: "find_email", name: "Email", type: "waterfall", target_field: "email", width: 220 },
  { id: "verify_email", name: "Email Verify", type: "waterfall", target_field: "email_verify", input_columns: ["find_email"], width: 140 },
]
const address = "info@example.test"
const found = { value: address, status: "complete", provider: "ddg_email" }
const results = [
  { find_email: { ...found, email_confidence: "generic", verify_status: "catch_all" },
    verify_email: { status: "complete", value: "catch_all", verify_status: "catch_all", provider: "smtp" } },
  { find_email: { ...found, email_confidence: "found", verify_status: "valid" },
    verify_email: { status: "error", value: null, verify_status: "unknown", error: "email_inconclusive: the mail server gave no clear answer" } },
  { find_email: { ...found, value: "a@example.test", verify_status: "invalid" },
    verify_email: { status: "error", value: null, verify_status: "unknown", error: "no_verifier: no verification is available" } },
]

test.beforeEach(async ({ page }) => {
  await installMocks(page, "light")
  await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
    ...workbookDetail, workbook: { ...workbookDetail.workbook, columns_config: columns },
    rows: workbookDetail.rows.map((row, i) => ({ ...row, data: row.lead, enrichments: results[i] })),
  } }))
})

test("email results distinguish guesses and individual verdicts without hover, including a blank verify value", async ({ page }) => {
  await page.goto(url)
  const email = page.locator('td[data-col-id="find_email"]')
  const verification = page.locator('td[data-col-id="verify_email"]')
  const guess = email.nth(0).getByText("Generic guess · Catch-all", { exact: true })
  await expect(guess).toBeVisible()
  expect(await guess.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(email.nth(0).getByText(address, { exact: true })).toBeVisible()
  await expect(email.nth(1).getByText("Valid", { exact: true })).toBeVisible()
  await expect(email.nth(1)).not.toContainText("guess")
  await expect(email.nth(2).getByText("Invalid", { exact: true })).toBeVisible()
  await expect(verification.nth(0)).toHaveText("Catch-all")
  await expect(verification.nth(1).getByText("Unknown")).toBeVisible()
  await expect(verification.nth(2).getByRole("link", { name: /Needs setup: no_verifier/ })).toBeVisible()
  await expect(verification.nth(2).getByText("Unknown")).toBeVisible()

  await email.nth(0).press("Space")
  const preview = page.getByRole("dialog")
  await expect(preview.getByText("Email · Generic guess · Catch-all", { exact: true })).toBeVisible()
  await expect(preview.getByText(address, { exact: true })).toBeVisible()
  await preview.getByRole("button", { name: "Next item" }).click()
  await expect(preview.getByText("Unknown", { exact: true })).toBeVisible()
})

test("live cell updates replace the old address and its evidence together", async ({ page }) => {
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(u => u.pathname === detail + "/ws", ws => { socket = ws })
  await page.goto(url)
  const cell = page.locator('td[data-grid-row="1"][data-col-id="find_email"]')
  await expect(cell.getByText("Valid", { exact: true })).toBeVisible()
  await expect.poll(() => !!socket).toBe(true)
  const update = { type: "cell_update", colId: "find_email", rowId: 2, leadId: 2, ...found }
  socket!.send(JSON.stringify({ ...update, email_confidence: "generic", verify_status: "unknown" }))
  await expect(cell.getByText("Generic guess · Unknown")).toBeVisible()
  await expect(cell.getByText("Valid", { exact: true })).toHaveCount(0)
  socket!.send(JSON.stringify({ ...update, value: "other@example.test", provider: "website_scraper", verify_status: null }))
  await expect(cell.getByText("other@example.test")).toBeVisible()
  await expect(cell.getByText("No verdict")).toBeVisible()
  await expect(cell).not.toContainText("guess")
})

async function openQuality(page: Page) {
  const actions = page.getByRole("group", { name: "Workbook actions" })
  const more = actions.getByRole("button", { name: "More", exact: true })
  if (await more.isVisible()) await more.click()
  await actions.getByRole("button", { name: "Email quality" }).click()
  return page.getByRole("dialog", { name: "Email quality" })
}

test("quality review jumps to the exact result after sorting and tracks live changes", async ({ page }) => {
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(u => u.pathname === detail + "/ws", ws => { socket = ws })
  await page.goto(url)
  await page.getByRole("button", { name: "Sort Email", exact: true }).click()
  const invalid = page.locator('[data-grid-row="0"][data-col-id="find_email"]')
  await expect(invalid).toContainText("Invalid")
  const dialog = await openQuality(page)
  await expect(dialog).toContainText("Page 1 only · 3 loaded rows")
  await expect(dialog.getByRole("button", { name: "Download verified CSV (1)" })).toBeEnabled()
  await dialog.getByRole("button", { name: /Invalid/ }).click()
  await dialog.getByRole("button", { name: "Row 3" }).click()
  await expect(invalid).toBeFocused()
  await openQuality(page)
  await expect.poll(() => !!socket).toBe(true)
  socket!.send(JSON.stringify({ type: "cell_update", colId: "find_email", rowId: 2, leadId: 2,
    ...found, email_confidence: "pattern_guess", verify_status: "valid" }))
  await expect(dialog.getByRole("button", { name: /Guess or risk/ })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Download verified CSV (0)" })).toBeDisabled()
})

test("verified download is local, column-specific, and limited to selected rows on the loaded page", async ({ page }) => {
  const view = { id: "v1", name: "Visible emails", workbook_id: workbookId, config: { filters: [], sort: [], hidden_columns: ["secret"] } }
  await page.route("**/views", route => route.fulfill({ json: { views: [view], total: 1 } }))
  const visible = { ...columns[0], id: "other", name: "Second address" }
  const valid = { ...found, verify_status: "valid", email_confidence: "found" }
  await page.route(u => u.pathname === detail, route => route.fulfill({ json: {
    ...workbookDetail, total_rows: 1001, has_more: true,
    workbook: { ...workbookDetail.workbook, columns_config: [
      ...columns, visible, { ...visible, id: "secret", name: "Hidden address" },
    ] },
    rows: workbookDetail.rows.map((row, i) => ({
      ...row, data: { ...row.lead, email: "raw@example.test" }, enrichments: {
        find_email: i === 0 ? found : { ...valid, value: `row${i + 1}@example.test` },
        verify_email: { status: "complete", value: "valid", verify_status: "valid" },
        other: { ...valid, email_confidence: "generic" },
        secret: { ...valid, value: "secret@example.test" },
      },
    })),
  } }))
  await page.goto(url)
  await page.getByRole("button", { name: "All rows", exact: true }).click()
  await page.getByRole("menuitem", { name: view.name }).click()
  await page.getByLabel("Select row 1", { exact: true }).check()
  await page.getByLabel("Select row 2", { exact: true }).check()
  const calls: string[] = []
  page.on("request", request => {
    if (/export\.csv|@example\.test|%40example\.test/.test(request.url()) || request.method() !== "GET") calls.push(request.method())
  })
  const dialog = await openQuality(page)
  await expect(dialog).toContainText("Page 1 only · 2 selected rows")
  await expect(dialog.getByRole("button", { name: /No verdict/ })).toBeVisible()
  const selector = dialog.getByLabel("Email column")
  await expect(selector.locator("option")).toHaveText(["Email", "Second address"])
  await selector.selectOption("other")
  await expect(dialog.getByRole("button", { name: /Download verified/ })).toBeDisabled()
  await selector.selectOption("find_email")
  const download = page.waitForEvent("download")
  await dialog.getByRole("button", { name: "Download verified CSV (1)" }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe("verified-emails-page-1.csv")
  const chunks: Buffer[] = []
  for await (const chunk of await file.createReadStream()) chunks.push(chunk)
  expect(Buffer.concat(chunks).toString()).toBe("email\r\nrow2@example.test\r\n")
  expect(calls).toEqual([])
})

test("an off-page selection never falls back to the full page or carries a previous result forward", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => {
    const next = new URL(route.request().url()).searchParams.get("cursor") === "next"
    return route.fulfill({ json: {
      ...workbookDetail, total_rows: 1001, has_more: !next, page: next ? 2 : 1, next_cursor: next ? null : "next",
      workbook: { ...workbookDetail.workbook, columns_config: columns },
      rows: [{ ...workbookDetail.rows[next ? 1 : 0], enrichments: results[1] }],
    } })
  })
  await page.goto(url)
  await page.getByLabel("Select row 1", { exact: true }).check()
  await page.getByRole("button", { name: "Next workbook page" }).click()
  await expect(page.getByLabel("Select row 2", { exact: true })).not.toBeChecked()
  const dialog = await openQuality(page)
  await expect(dialog).toContainText("Page 2 only · 0 selected rows")
  await expect(dialog.getByRole("button", { name: /Download verified/ })).toBeDisabled()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Select all 1001 matching rows" }).click()
  await openQuality(page)
  await expect(dialog).toContainText("Page 2 only · 1 selected row")
  await expect(dialog.getByRole("button", { name: "Download verified CSV (1)" })).toBeEnabled()
})

test("a refused workbook cannot expose review or download actions", async ({ page }) => {
  await page.route(u => u.pathname === detail, route => route.fulfill({ status: 403, json: { detail: "No access" } }))
  await page.goto(url)
  await expect(page.getByText(/Workbook not found or you don't have access/)).toBeVisible()
  await expect(page.getByRole("button", { name: /Email quality|Download verified/, includeHidden: true })).toHaveCount(0)
})
