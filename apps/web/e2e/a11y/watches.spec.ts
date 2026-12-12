import { expect, test } from "@playwright/test"
import { signals, watches } from "./fixtures/data"
import { installMocks } from "./helpers"

test.beforeEach(async ({ page }) => installMocks(page, "light"))

test("cancelling watch deletion leaves the list open", async ({ page }) => {
  await page.goto("/watches")
  const actions = page.getByRole("button", { name: "Actions for Northwind Logistics" })
  await actions.click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const dialog = page.getByRole("dialog", { name: "Delete watch?" })
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/watches$/)
  await expect(actions).toBeVisible()
})

test("a queued watch poll fetches its delayed results without another POST", async ({ page }) => {
  const watch = watches.watches[0]
  let posts = 0
  let checks = 0
  await page.route("**/api/watches/w-1/poll", route => {
    posts++
    return route.fulfill({ status: 202, json: { status: "already_queued", fire_key: "key" } })
  })
  await page.route("**/api/watches/w-1", route => {
    if (posts) checks++
    return route.fulfill({ json: checks < 2 ? watch : { ...watch, last_polled_at: new Date().toISOString() } })
  })
  await page.route("**/api/watches/w-1/signals", route => route.fulfill({
    json: { signals: checks >= 2 ? signals.signals : [], has_more: false, next_cursor: null },
  }))
  await page.goto("/watches?id=w-1")
  await expect(page.getByText("No signals yet")).toBeVisible()
  await page.getByRole("button", { name: "Poll now" }).click()
  await expect(page.getByRole("button", { name: "Checking…" })).toBeDisabled()
  await expect(page.getByText(signals.signals[0].title)).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole("button", { name: "Poll now" })).toBeEnabled()
  expect(posts).toBe(1)
})
