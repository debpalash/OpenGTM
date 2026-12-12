import { expect, test } from "@playwright/test"
import { workbookId } from "./fixtures/data"
import { installMocks } from "./helpers"

test.use({ viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true })

test("tapping the edge of a row checkbox selects only that row", async ({ page }) => {
  await installMocks(page, "dark")
  for (const route of ["/companies", "/people", "/leads", "/workbooks/" + workbookId]) {
    await page.goto(route)
    const rows = page.locator("tbody").getByRole("checkbox")
    const first = rows.first()
    await expect(first).not.toBeChecked()
    // Tapping near the top edge used to toggle the select-all header in Chromium.
    const bounds = await first.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(32)
    expect(bounds?.height).toBeGreaterThanOrEqual(32)
    await first.tap({ position: { x: 3, y: 3 } })
    await expect(first).toBeChecked()
    await expect(rows.nth(1)).not.toBeChecked()
    await expect(page).toHaveURL(route)
    if (route === "/companies" || route === "/people") {
      const selection = page.getByRole("region", { name: "Selected records" })
      await expect(selection).toContainText("1 selected")
      const more = selection.getByRole("button", { name: "More actions" })
      const clear = selection.getByRole("button", { name: "Clear" })
      await expect(more).toBeInViewport({ ratio: 1 })
      await expect(clear).toBeInViewport({ ratio: 1 })
      await clear.tap()
      await expect(selection).toHaveCount(0)
    }
  }
})

test("tapping the signal type label changes the new watch", async ({ page }) => {
  await installMocks(page, "light")
  await page.goto("/watches?create=1")
  const types = page.getByRole("group", { name: "Signal types" })
  const first = types.getByRole("checkbox").first()
  await expect(first).toBeChecked()
  await types.locator("label").first().tap({ position: { x: 30, y: 4 } })
  await expect(first).not.toBeChecked()
  await expect(types.getByRole("checkbox").nth(1)).toBeChecked()
})
