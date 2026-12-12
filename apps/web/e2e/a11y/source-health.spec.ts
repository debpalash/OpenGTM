import { readFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { externalRequests, installMocks } from "./helpers"

const catalog = ["Fiverr", "Clutch", "JustDial", "Kompass", "G2", "Upwork"].map((name, index) => ({
  id: name.toLowerCase(), name, category: "global_directory", icon: "search",
  strategy: "registry", enabled: index > 0, description: "Business listings"
}))
const stamp = "2026-11-20T16:17:00.123456"
const checked = {
  state: "healthy", last_probe_at: stamp, last_yield: 4, last_ok_at: stamp,
  last_outage_at: null, manual_override: false
}
const rows = [
  { ...checked, name: "clutch" },
  { ...checked, name: "justdial", state: "degraded", last_yield: 0, last_ok_at: null },
  { ...checked, name: "kompass", state: "auto_disabled", last_yield: 0, last_ok_at: null },
  { ...checked, name: "g2", last_outage_at: stamp, last_yield: 0, last_ok_at: null },
  { ...checked, name: "upwork", manual_override: true, last_probe_at: null, last_yield: null, last_ok_at: null }
]

test.beforeEach(async ({ page }) => {
  await installMocks(page, "light")
  await page.route("**/api/settings/sources", route => route.fulfill({ json: catalog }))
})

test("search evidence distinguishes failures, outages, overrides and unchecked sources", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  let reset = false
  await page.route("**/api/settings/sources/health", route => route.fulfill({ json: {
    probe_enabled: true, enforce: true,
    sources: rows.map(row => reset && row.name === "kompass" ? { ...row, state: "healthy" } : row)
  } }))
  await page.route("**/api/settings/sources/kompass/health/reset", route => {
    reset = route.request().method() === "POST"
    return route.fulfill({ json: { name: "kompass", state: "healthy" } })
  })
  await page.goto("/sources")
  await expect(page.getByText("4 hits", { exact: true })).toBeVisible()
  await expect(page.getByText("Not checked · Manual")).toBeVisible()
  const upwork = page.getByText("Upwork", { exact: true })
  expect(await upwork.evaluate(el => {
    const text = document.createRange()
    text.selectNodeContents(el)
    return text.getClientRects().length
  })).toBe(1)
  await expect(page.getByText("Search checks on · 4 checked · 3 flagged")).toBeVisible()
  const filter = page.getByLabel("Filter source status")
  await filter.selectOption("review")
  await expect(page.getByRole("switch")).toHaveCount(3)
  await expect(page.getByText("Degraded", { exact: true })).toBeVisible()
  await expect(page.getByText("Outage", { exact: true })).toBeVisible()
  const kompass = page.getByRole("listitem").filter({ hasText: "Kompass" })
  await kompass.getByText("Auto-skipped").click()
  await expect(kompass.getByText(/Last check: 2026-11-20 16:17 UTC/)).toBeVisible()
  await expect(kompass.getByText(/Skipped during registry collection/)).toBeVisible()
  await kompass.getByRole("button", { name: "Reset checks" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Reset checks" }).click()
  await expect(page.getByText("No hits", { exact: true })).toBeVisible()
  await filter.selectOption("unchecked")
  await expect(page.getByRole("switch")).toHaveCount(2)
  await page.getByText(/Search checks on/).click()
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "Download report" }).click()
  const report = JSON.parse(await readFile(await (await download).path(), "utf8"))
  expect(report.sources).toHaveLength(6)
  expect(report.sources[0]).toMatchObject({ id: "fiverr", enabled: false, check: null })
  expect(report.sources[3].check).toMatchObject({ state: "healthy", last_yield: 0 })
  expect(await page.locator(".sources-scroll").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(externalRequests(page)).toEqual([])
})

test("unavailable checks are not treated as healthy and enabling requires confirmation", async ({ page }) => {
  let enabled = false
  let failed = true
  await page.route("**/api/settings/sources/health", route => route.fulfill({ json: failed
    ? { error: "internal error", total: 0, sources: [] }
    : { probe_enabled: false, enforce: false, sources: rows } }))
  await page.route("**/api/settings/sources/fiverr?enabled=true", route => {
    enabled = route.request().method() === "PUT"
    return route.fulfill({ json: { id: "fiverr", enabled } })
  })
  await page.goto("/sources")
  await page.getByText("Search checks unavailable").click()
  await expect(page.getByRole("button", { name: "Download report" })).toHaveCount(0)
  failed = false
  await page.getByRole("button", { name: "Reload status" }).click()
  await expect(page.getByText(/Search checks off/)).toBeVisible()
  await expect(page.getByText("Flagged", { exact: true })).toBeVisible()
  await expect(page.getByText("Auto-skipped")).toHaveCount(0)
  const toggle = page.getByRole("switch", { name: "Fiverr data source" })
  await toggle.click()
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect(toggle).not.toBeChecked()
  expect(enabled).toBe(false)
  await toggle.click()
  await page.getByRole("button", { name: "Enable source", exact: true }).click()
  await expect(toggle).toBeChecked()
  expect(enabled).toBe(true)
  expect(externalRequests(page)).toEqual([])
})
