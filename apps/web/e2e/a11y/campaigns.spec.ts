import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"

test("changing tiers blocks stale recipients and preserves generated emails on a failed retry", async ({ page }) => {
  await installMocks(page, "light")
  let unavailable = true
  await page.route(url => url.pathname === "/api/leads" && url.searchParams.get("tier") === "warm", route => {
    if (unavailable) return route.fulfill({ status: 503, json: { detail: "Unavailable" } })
    return route.fulfill({ json: [{ id: 7, email: "demo@example.com" }] })
  })
  const requests: unknown[] = []
  await page.route("**/api/campaigns/generate", route => {
    requests.push(route.request().postDataJSON())
    return requests.length === 1
      ? route.fulfill({ json: { emails: [{ company: "Demo", subject: "Hello", body: "Our introduction" }] } })
      : route.fulfill({ status: 429, json: { detail: "Generation limit reached" } })
  })
  await page.goto("/campaigns")
  await page.getByLabel("Your offer").fill("Faster shipping")
  await expect(page.getByLabel("Additional context")).toBeHidden()
  await page.getByText("Add context", { exact: true }).click()
  await page.getByLabel("Additional context").fill("New store")
  await page.getByText("Context added", { exact: true }).click()
  const generate = page.getByRole("button", { name: /^Draft (?:\d+ )?emails?$/ })
  await expect(generate).toHaveAccessibleName("Draft 2 emails")
  await expect(generate).toBeEnabled()
  await page.getByRole("combobox", { name: "Target tier" }).click()
  await page.getByRole("option", { name: /Warm leads/i }).click()
  await expect(page.getByText("Could not load leads.", { exact: false })).toBeVisible()
  await expect(generate).toBeDisabled()
  unavailable = false
  await page.getByRole("button", { name: "Try again" }).click()
  await generate.click()
  await expect(page.getByText("Our introduction")).toBeVisible()
  expect(requests).toEqual([{ lead_ids: [7], value_proposition: "Faster shipping", extra_context: "New store", tone: "professional" }])
  await generate.click()
  await expect(page.getByText("Generation limit reached")).toBeVisible()
  await expect(page.getByText("Our introduction")).toBeVisible()
})
