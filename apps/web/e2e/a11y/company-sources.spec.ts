import { expect, test } from "@playwright/test"
import { companyRecords } from "./fixtures/data"
import { installMocks } from "./helpers"

test("company Sources keeps observed URLs distinct from import and company provenance", async ({ page }) => {
  await installMocks(page, "light")
  const profile = "https://ranking.example/northwind"
  const research = "https://northwind.example/what-we-do"
  const archived = "https://northwind.example/older-brief"
  const fields = { ...companyRecords.records[0].fields, source_url: profile, research_source_url: research, research_checked_at: "2026-11-28" }
  await page.route("**/api/records/company/c1", route => route.fulfill({ json: { ...companyRecords.records[0], fields } }))
  await page.route("**/api/records/company/c1/outreach", route => route.fulfill({
    json: { people: 0, with_email: 0, signals: [], activity: [] }
  }))
  await page.route("**/api/records/company/c1/history", route => route.fulfill({ json: [
    ["source_url", profile], ["research_source_url", research], ["research_checked_at", fields.research_checked_at],
    ["research_source_url", archived], ["research_source_url", "javascript:alert(1)"]
  ].map(([field, value], i) => ({
    id: i + 1, field, value, record_type: "company", source: "import:global-100-2026",
    observed_at: "2026-11-28T00:00:00Z", accepted: i < 3
  })) }))
  await page.goto("/companies?record=c1")
  await page.getByRole("tab", { name: "Sources" }).click()
  const row = (value: string) => page.getByRole("article").filter({ hasText: value })
  for (const [value, target] of [[profile, profile], [research, research], [fields.research_checked_at, research], [archived, archived]]) {
    await expect(row(value)).toContainText("global-100-2026")
    await expect(row(value).getByRole("link", { name: "Source" })).toHaveAttribute("href", target)
  }
  await expect(row("javascript:")).toBeVisible()
  await expect(row("javascript:").getByRole("link")).toHaveCount(0)
})
