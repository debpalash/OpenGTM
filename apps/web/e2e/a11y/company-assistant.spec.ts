import { expect, test } from "@playwright/test"
import { installMocks } from "./helpers"
import { companyRecords } from "./fixtures/data"

test("asking about a company prepares an editable draft in its workspace", async ({ page }) => {
  await installMocks(page, "dark")
  const company = companyRecords.records[0]
  await page.route("**/api/records/company/c1", route => route.fulfill({ json: company }))
  await page.route("**/api/records/company/c1/outreach", route => route.fulfill({
    json: { people: 0, with_email: 0, signals: [], activity: [] }
  }))
  const sends: string[] = []
  page.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/copilotkit") sends.push(req.url())
  })
  await page.goto("/companies?record=c1")
  await page.getByRole("button", { name: "Ask Assistant", exact: true }).click()
  const panel = page.getByRole("dialog", { name: "Quick chat" })
  const composer = panel.getByRole("textbox")
  await expect(composer).toHaveValue(/Northwind Logistics.*northwind\.example.*Logistics/)
  await expect(composer).toBeFocused()
  await composer.fill("What changed at Northwind?")
  await composer.press("Escape")
  await expect(panel).toBeHidden()
  expect(new URL(page.url()).pathname).toBe("/companies")
  await page.getByRole("button", { name: "Open quick chat" }).click()
  await expect(composer).toHaveValue("What changed at Northwind?")
  expect(sends).toEqual([])
})
