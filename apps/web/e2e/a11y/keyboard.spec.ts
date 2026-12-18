import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"

test.beforeEach(async ({ page }) => {
  await installMocks(page, "light")
  await page.goto("/workbooks")
})

test("command palette respects editors, result navigation and focus return", async ({ page }) => {
  const search = page.getByRole("textbox", { name: "Search workbooks" })
  const trigger = page.getByRole("button", { name: "Browse templates" })
  const palette = page.getByRole("dialog", { name: "Command Palette" })
  await search.press("Control+k")
  await expect(palette).toHaveCount(0)
  await expect(search).toBeFocused()

  await trigger.press("Control+k")
  const commands = palette.getByRole("combobox", { name: "Search commands" })
  await expect(commands).toBeFocused()
  await commands.press("ArrowDown")
  await commands.press("Control+k")
  await expect(commands).toBeFocused()
  await commands.press("Escape")
  await expect(trigger).toBeFocused()
})

test("Space on a workbook action activates the button and keeps shortcuts out of the dialog", async ({ page }) => {
  const actions = page.getByRole("button", { name: "Actions for Q4 Logistics Prospects" })
  await actions.press("Enter")
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const dialog = page.getByRole("alertdialog", { name: "Delete Q4 Logistics Prospects?" })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Control+k")
  await expect(page.getByRole("dialog", { name: "Command Palette" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(actions).toBeFocused()
})
