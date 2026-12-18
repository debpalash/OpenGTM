import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"
import { signals, watches, workbookId } from "./fixtures/data"

test.use({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true })
test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("watch setup waits for flags and can recover from an outage", async ({ page }) => {
  await page.route("**/api/flags", route => route.fulfill({ status: 503, json: { detail: "Unavailable" } }), { times: 1 })
  await page.goto("/watches")
  const retry = page.getByRole("button", { name: "Try again" })
  await expect(retry).toBeVisible()
  await expect(page.getByText("No watches yet")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New Watch" })).toHaveCount(0)
  await retry.click()
  await page.getByRole("button", { name: "New Watch" }).click()
  const lead = page.locator("#watch-lead")
  await expect(lead).toBeHidden()
  const options = page.locator("summary").filter({ hasText: /Link a lead|Lead abc/ })
  await options.click()
  await lead.fill("abc")
  await options.click()
  await expect(page.getByRole("alert")).toContainText("Check the lead ID")
  await options.click()
  await lead.fill("123")
  await expect(lead).toBeVisible()
})

test("phone keeps the first signal in view and chat off the data", async ({ page }) => {
  await page.goto("/signals")
  await expect(page.getByText(signals.signals[0].title)).toBeInViewport()
  await expect(page.getByText("Daily weighted intent")).toBeHidden()
  await page.getByRole("button", { name: "Trends", exact: true }).click()
  await expect(page.getByText("Daily weighted intent")).toBeVisible()
  await page.goto("/analytics")
  await expect(page.locator(".gtm-topbar").getByRole("button", { name: "Open quick chat" })).toBeInViewport()
})

test("watch names survive errors and both feeds retain earlier pages on retry", async ({ page }) => {
  const watch = { ...watches.watches[0], consecutive_failures: 3, last_error: "Source unavailable" }
  const signal = signals.signals[0]
  for (const [path, key, item, size] of [
    ["/api/watches", "watches", watch, 100],
    ["/api/watches/w-1/signals", "signals", signal, 50]
  ] as const) {
    let fail = true
    await page.route(url => url.pathname === path, route => {
      const next = new URL(route.request().url()).searchParams.get("cursor")
      if (next === "older" && fail) {
        fail = false
        return route.fulfill({ status: 503, json: { detail: "Unavailable" } })
      }
      const rows = Array.from({ length: next ? 1 : size }, (_, i) => {
        const n = next ? size + 1 : i + 1
        return { ...item, id: n === 1 ? item.id : String(n), title: "Signal " + n, target: "Northwind Logistics " + n }
      })
      return route.fulfill({ json: { [key]: rows, has_more: !next, next_cursor: next ? null : "older" } })
    })
  }
  await page.route("**/api/watches/w-1", route => route.fulfill({ json: watch }))
  await page.goto("/watches")
  const first = page.getByText("Northwind Logistics 1", { exact: true })
  await expect(first).toBeInViewport()
  expect(await first.evaluate(el => el.clientWidth >= el.scrollWidth)).toBe(true)
  await expect(page.getByRole("button", { name: "Actions for Northwind Logistics 1", exact: true })).toHaveCSS("opacity", "1")
  const more = page.getByRole("button", { name: "Load more", exact: true })
  for (const [initial, last] of [[first, "Northwind Logistics 101"], [page.getByText("Signal 1", { exact: true }), "Signal 51"]] as const) {
    await more.click()
    const retry = page.getByRole("button", { name: "Retry loading more" })
    await expect(retry).toBeVisible()
    await expect(initial).toBeVisible()
    await retry.click()
    await expect(page.getByText(last, { exact: true })).toBeVisible()
    await expect(more).toHaveCount(0)
    if (initial === first) await first.click()
  }
})

test("compact workbook keeps review visible and secondary tools reachable", async ({ page }) => {
  await page.goto("/workbooks/" + workbookId)
  const grid = page.getByRole("grid")
  await expect(grid).toBeVisible()
  expect((await grid.boundingBox())!.y).toBeLessThan(240)
  await expect(page.getByRole("button", { name: "Review run" })).toBeVisible()
  await page.getByRole("button", { name: "More", exact: true }).click()
  for (const name of ["Import", "Export", "Source Engine", "Fill missing", "Run history"]) {
    await expect(page.getByRole("menuitem", { name, exact: true })).toBeInViewport()
  }
})

test("record scope and legacy filters stay accessible on a narrow screen", async ({ page }) => {
  await page.goto("/companies")
  const filter = page.getByRole("combobox", { name: "Filter companies" })
  await filter.click()
  await page.getByRole("option", { name: "High & potential fit" }).click()
  await expect(filter).toContainText("High & potential fit")
  expect(await filter.locator('[data-slot="select-value"]').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.goto("/leads")
  await page.getByRole("button", { name: "Filters", exact: true }).click()
  for (const name of ["City", "Tier"]) {
    await expect(page.getByRole("combobox", { name })).toBeInViewport()
  }
})
