import { expect, test, type Locator } from "@playwright/test"
import { resolve } from "node:path"
import { companyRecords } from "../a11y/fixtures/data"
import { externalRequests, installMocks } from "../a11y/helpers"

const source = "https://northwind.example/news/rotterdam"
const opening = "Hi Maya,\n\nWith two new hubs in Rotterdam, how will your team flag temperature changes between warehouses?"
const question = "Could I send our cold chain checklist?"
const subject = "Handoffs at the Rotterdam hubs"
const company = companyRecords.records[0]
const northwind = {
  ...company,
  fields: {
    ...company.fields, description: "Cold chain logistics for food distributors.", next_action: "Review brief",
    research_source_url: source, research_checked_at: "2026-12-11", outreach_draft: opening,
    business_units: "Cold storage", target_roles: "VP Operations", fit_hypothesis: "Track temperature at each handoff.",
    why_now: "Northwind raised $24M for two cold storage hubs in Rotterdam.",
  },
}
const accounts = [
  ["Aster Freight", "Temperature-controlled freight"],
  ["Blue Oak Energy", "Grid infrastructure"],
  ["Cloudline Foods", "Food distribution"],
  ["Dovetail Marine", "Ocean freight"],
  ["Eastbank Rail", "Rail logistics"],
  ["Firwood Supply", "Warehouse equipment"],
  ["Greenline Labs", "Clinical research"],
  ["Harbor Harvest", "Seafood exports"],
  ["Ironwood Systems", "Fleet management"],
  ["Jasper Grocers", "Wholesale groceries"],
  ["Lighthouse Health", "Medical supplies"],
  ["Pacific Slate", "Construction materials"],
  ["Riverbend Foods", "Food manufacturing"],
  ["Westport Shipping", "Container handling"],
].map(([name, description], index) => ({
  ...company, id: "account-" + index, company_id: "account-" + index,
  fields: { name, description, domain: name.split(" ")[0].toLowerCase() + ".example", next_action: "Check fit" },
}))
const recordsByName = [...accounts, northwind].sort((a, b) => a.fields.name.localeCompare(b.fields.name))

test("find a company, review the evidence and save a personalized draft", async ({ context, page }) => {
  // No server. Only the build, the stage and in-memory fixtures can answer requests.
  const dist = resolve(process.env.TOUR_DIST || "dist")
  const origin = "http://127.0.0.1"
  await context.route("**/*", route => route.abort())
  await installMocks(page, "light")
  const writes: string[] = []
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  const sequences = "/api/outreach/sequences"
  let saved: Record<string, unknown> | undefined
  await page.route("**/*", route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path === "/api/events/ticket" && request.method() === "POST") return route.fallback()
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + path)
      if (path !== sequences || request.method() !== "POST") return route.abort()
      const id = "draft-1"
      saved = { ...request.postDataJSON(), id, status: "draft", stats: {}, updated_at: "2026-12-12T12:00:00Z" }
      return route.fulfill({ json: { id } })
    }
    if (path === "/tour") return route.fulfill({ path: "e2e/tour/stage.html" })
    if (path === "/manrope.woff2") {
      return route.fulfill({ path: "node_modules/@fontsource/manrope/files/manrope-latin-800-normal.woff2" })
    }
    if (path === "/companies") return route.fulfill({ path: resolve(dist, "index.html") })
    if (/^\/(assets\/)?[\w.-]+\.(js|css|woff2?|svg|png)$/.test(path)) {
      return route.fulfill({ path: resolve(dist, path.slice(1)) })
    }
    if (path === "/api/records/company") {
      const query = (url.searchParams.get("q") || url.searchParams.get("search") || "").toLowerCase()
      const records = recordsByName.filter(c => c.fields.name.toLowerCase().includes(query))
      return route.fulfill({ json: { ...companyRecords, records, total: records.length } })
    }
    if (path === "/api/records/company/c1") return route.fulfill({ json: northwind })
    if (path === "/api/records/company/c1/outreach") {
      return route.fulfill({ json: { people: 0, with_email: 0, signals: [], activity: [] } })
    }
    if (path === sequences + "/draft-1") return route.fulfill({ json: saved })
    return route.fallback()
  })

  // Assertions synchronize the walkthrough. The pauses only set reading time in the recording.
  const hold = (ms: number) => page.waitForTimeout(ms)
  async function chapter(n: number, title: string, note: string) {
    await page.evaluate(({ n, title, note }) => {
      document.querySelector("small")!.textContent = "0" + n + "  /  04"
      document.querySelector("h1")!.textContent = title
      document.querySelector("p")!.textContent = note
      document.body.style.setProperty("--done", n * 25 + "%")
      document.querySelector("article")!.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1 }], 330)
    }, { n, title, note })
  }
  async function click(target: Locator) {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    const pointer = page.locator("#pointer")
    await pointer.evaluate((el, box) => {
      el.style.transform = "translate(" + (box.x + Math.min(90, box.width / 2)) + "px," + (box.y + box.height / 2) + "px)"
      el.style.opacity = "1"
    }, box)
    await hold(700)
    await target.click()
    await pointer.evaluate(el => { el.style.opacity = "0" })
    await hold(260)
  }

  await page.goto(origin + "/tour")
  const ui = page.frameLocator("iframe")
  const search = ui.getByRole("searchbox")
  await expect(search).toBeVisible()
  await chapter(1, "Find the account", "Northwind just raised $24M. Where will the money go?")
  await hold(1900)
  await click(search)
  await search.pressSequentially("Northwind", { delay: 72 })
  await expect(ui.locator(".records-name")).toHaveCount(1)
  await hold(580)
  await click(ui.locator(".records-name").filter({ hasText: "Northwind Logistics" }))
  await chapter(2, "Read the brief", "Two new sites mean more handoffs. Check the timing and the source.")
  const brief = ui.getByText("Outreach brief", { exact: true })
  await click(brief)
  await brief.evaluate(el => el.parentElement!.scrollIntoView({ block: "center", behavior: "smooth" }))
  const profile = ui.getByRole("region", { name: "Company profile" })
  await expect(profile.getByText(northwind.fields.why_now, { exact: true })).toBeVisible()
  await expect(profile.getByRole("link", { name: "Research source" })).toHaveAttribute("href", source)
  await hold(420)
  const screen = page.locator("iframe")
  await screen.evaluate(el => el.classList.add("brief"))
  await hold(4200)
  await screen.evaluate(el => el.classList.remove("brief"))
  await hold(700)
  const draft = ui.getByRole("link", { name: "Draft outreach" })
  await draft.evaluate(el => el.scrollIntoView({ block: "center", behavior: "smooth" }))
  await hold(850)
  await click(draft)
  await chapter(3, "Make it personal", "Mention Rotterdam. Offer Maya a checklist for the new hubs.")
  const body = ui.getByLabel("Body", { exact: true })
  await expect(body).toHaveValue(opening)
  await expect(ui.getByRole("link", { name: "Research source" })).toHaveAttribute("href", source)
  const title = ui.getByLabel("Subject", { exact: true })
  await hold(900)
  await click(title)
  await title.selectText()
  await title.pressSequentially(subject, { delay: 53 })
  await click(body)
  await body.press("Control+End")
  await body.press("Enter")
  await body.press("Enter")
  await body.pressSequentially(question, { delay: 48 })
  await expect(body).toHaveValue(opening + "\n\n" + question)
  await hold(1950)
  expect(writes).toEqual([])
  await click(ui.getByRole("button", { name: "Save draft sequence" }))
  await expect(ui.getByRole("button", { name: "Activate", exact: true })).toBeDisabled()
  await chapter(4, "Ready for review", "One draft saved. No contacts enrolled. No email sent.")
  await hold(350)
  await screen.evaluate(el => el.classList.add("draft"))
  await hold(3200)
  expect(saved).toMatchObject({
    description: expect.stringContaining(source),
    steps: [{ subject, body_html: expect.stringContaining(question) }],
  })
  expect(writes).toEqual(["POST " + sequences])
  expect(externalRequests(page)).toEqual([])
  expect(errors).toEqual([])
})
