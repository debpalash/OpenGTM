import { expect, test } from "@playwright/test"
import { llmProviders } from "./fixtures/real-shapes"
import { installMocks } from "./helpers"

test.use({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true })
test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("the phone settings picker reaches every section without sideways scrolling", async ({ page }) => {
  await page.route("**/api/settings/enrichment-perf", route => route.fulfill({
    json: { row_concurrency: 4, provider_workers: 2, provider_timeout: 30, max_providers: 3, retry_passes: 1 }
  }))
  await page.goto("/settings?tab=email")
  const picker = page.getByRole("combobox", { name: "Settings section" })
  await expect(picker).toHaveValue("email")
  await expect(picker.locator("option")).toHaveCount(8)
  await picker.selectOption("pipeline")
  await expect(page.getByLabel("Retries", { exact: true })).toHaveValue("1")
  await expect(page.getByRole("tablist", { name: "Settings sections" })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test("filtering a folded provider catalog preserves unsaved changes", async ({ page }) => {
  const more = Array.from({ length: 8 }, (_, i) => ({ ...llmProviders.providers[1], id: "extra-" + i, name: "Provider " + i }))
  await page.route("**/api/settings/providers", route => route.fulfill({
    json: { ...llmProviders, providers: [...llmProviders.providers, ...more] }
  }))
  await page.goto("/settings")
  const search = page.getByLabel("Search AI providers")
  const provider = page.getByRole("button", { name: /Provider 5/ })
  await expect(page.getByRole("button", { name: "Show all 10 providers" })).toBeVisible()
  await expect(provider).toBeHidden()
  await search.fill("Provider 5")
  await provider.click()
  const model = page.locator("#provider-extra-5-model")
  await model.fill("Changed model")
  await search.clear()
  await expect(provider).toBeHidden()
  await page.getByRole("button", { name: "Show all 10 providers" }).click()
  await expect(model).toHaveValue("Changed model")
})

test("source search matches descriptions without changing an enabled source", async ({ page }) => {
  const sources = Array.from({ length: 16 }, (_, index) => ({
    id: "src" + index, name: "Source " + index, icon: "search", strategy: "search", enabled: true,
    category: index < 6 ? "core" : "news", description: "Data from region " + index
  }))
  await page.route("**/api/settings/sources", route => route.fulfill({ json: sources }))
  await page.goto("/sources")
  const target = page.getByRole("switch", { name: "Source 15 data source" })
  await expect(page.getByRole("switch", { name: "Source 0 data source" })).toBeVisible()
  await page.getByRole("searchbox", { name: "Search data sources" }).fill("region 15")
  await expect(target).toBeVisible()
  await expect(page.getByRole("switch", { name: "Source 0 data source" })).toBeHidden()
  await page.locator(".source-name").filter({ hasText: "Source 15" }).click()
  await expect(page.getByText("Data from region 15")).toBeVisible()
  await expect(target).toBeChecked()
  await page.getByRole("combobox", { name: "Filter source status" }).selectOption("disabled")
  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(page.getByRole("switch", { name: "Source 0 data source" })).toBeVisible()
})
