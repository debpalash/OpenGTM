import { expect, test, type Page } from "@playwright/test"
import { me, workbookId } from "./fixtures/data"
import { externalRequests, installMocks } from "./helpers"

const slug = "lead-enrichment"
const gallery = "/api/templates/gallery"
const review = `/templates?recipe=${slug}`
const publicUrl = `https://opengtm.palash.dev/playbooks/${slug}/`

async function installGallery(page: Page) {
  await installMocks(page, "light")
  const requests: string[] = []
  await page.route(`**${gallery}/**`, route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    requests.push(`${req.method()} ${path}`)
    if (path === `${gallery}/${slug}/instantiate` && req.method() === "POST") {
      return route.fulfill({ status: 201, json: { id: workbookId } })
    }
    if (path !== `${gallery}/${slug}`) return route.fulfill({ status: 404, json: {} })
    return route.fulfill({ json: { slug, workbook: { columns: [
      { id: "company", name: "Company", type: "lead_field", lead_field: "company" },
      { id: "site", name: "Site", type: "lead_field", lead_field: "website" },
      { id: "email", name: "Email", type: "waterfall", waterfall: ["website_scraper", "hunter_io"], condition: '{email} == ""' },
      { id: "score", name: "Score", type: "enrichment", provider: "lead_scorer" },
    ] } } })
  })
  return requests
}

test("a shared link survives sign-in and creates only after an explicit action", async ({ page }) => {
  const requests = await installGallery(page)
  let signedIn = false
  await page.route("**/auth/me", route => route.fulfill(signedIn ? { json: me } : { status: 403, json: {} }))
  await page.route("**/auth/token", route => {
    signedIn = true
    return route.fulfill({ json: { access_token: "signed-in" } })
  })
  await page.goto(review)
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel("Username", { exact: true }).fill("admin")
  await page.getByLabel("Password", { exact: true }).fill("test-password")
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page).toHaveURL(review)
  const dialog = page.getByRole("dialog", { name: "Lead enrichment" })
  await expect(dialog.getByRole("listitem")).toHaveText([/Company/, /Site/, /Email.*website_scraper → hunter_io/, /Score.*lead_scorer/])
  expect(requests).toEqual([`GET ${gallery}/${slug}`])
  await dialog.getByRole("button", { name: /Create workbook/ }).press("Enter")
  await expect(page).toHaveURL(`/workbooks/${workbookId}`)
  expect(requests).toEqual([`GET ${gallery}/${slug}`, `POST ${gallery}/${slug}/instantiate`])
})

test("SSO carries only the recipe across a full-page redirect", async ({ page }) => {
  const requests = await installGallery(page)
  let signedIn = false
  await page.route("**/auth/me", route => route.fulfill(signedIn ? { json: me } : { status: 403, json: {} }))
  await page.route("**/auth/sso/acme/login", route => {
    signedIn = true
    return route.fulfill({ status: 303, headers: { location: "/login#sso_access_token=returned" } })
  })
  await page.goto(`${review}&next=https://example.com&workspace=private#secret`)
  await page.getByLabel("SSO workspace slug").fill("acme")
  await page.getByRole("button", { name: "Continue with SSO" }).click()
  await expect(page).toHaveURL(review)
  await expect(page.getByRole("list", { name: "Workbook columns" })).toBeVisible()
  expect(requests).toEqual([`GET ${gallery}/${slug}`])
  expect(externalRequests(page)).toEqual([])
})

test("a viewer can review on a phone and recover a public link when copy is blocked", async ({ page }) => {
  const requests = await installGallery(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.route("**/api/records/access", route => route.fulfill({ json: { can_write: false } }))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("blocked") } } })
    document.execCommand = () => false
  })
  await page.goto(`${review}&workspace=private#secret`)
  const dialog = page.getByRole("dialog", { name: "Lead enrichment" })
  await expect(dialog.getByRole("button", { name: /Create workbook/ })).toBeDisabled()
  await expect(dialog.getByText(/View only/)).toBeVisible()
  await dialog.getByRole("button", { name: "Copy public link" }).click()
  const input = dialog.getByRole("textbox", { name: /Clipboard unavailable/ })
  await expect(input).toHaveValue(publicUrl)
  await expect(input).toBeFocused()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dialog.getByRole("button", { name: "Back to gallery" }).click()
  await expect(page).toHaveURL("/templates")
  await expect(page.getByRole("searchbox")).toBeFocused()
  expect(requests).toEqual([`GET ${gallery}/${slug}`])
  expect(externalRequests(page)).toEqual([])
})

test("missing recipes never open a different workflow, and sharing from a card needs no detail request", async ({ page }) => {
  const requests = await installGallery(page)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => sessionStorage.setItem("test:clipboard", value) } })
  })
  await page.goto("/templates?recipe=missing")
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("alert")).toContainText("your version of OpenGTM")
  await expect(dialog.getByRole("button", { name: /Create workbook/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL("/templates")
  await page.getByRole("searchbox").fill("Lead")
  const card = page.getByRole("region", { name: "Templates" }).locator("details").first()
  await card.locator("summary").press("Enter")
  await card.getByRole("button", { name: "Copy public link" }).press("Enter")
  expect(await page.evaluate(() => sessionStorage.getItem("test:clipboard"))).toBe(publicUrl)
  expect(requests).toEqual([])
  const open = card.getByRole("link", { name: "Review workflow" })
  await open.press("Enter")
  await expect(page).toHaveURL(review)
  await expect(dialog.getByRole("list", { name: "Workbook columns" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(open).toBeFocused()
  await expect(page.getByRole("searchbox")).toHaveValue("Lead")
  expect(requests).toEqual([`GET ${gallery}/${slug}`])
})
