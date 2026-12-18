import { expect, test, type Page } from "@playwright/test"
import { installMocks } from "./helpers"
import { companyRecords } from "./fixtures/data"

async function openCompany(page: Page, fields: Record<string, unknown>) {
  await installMocks(page, "dark")
  const company = { ...companyRecords.records[0], fields }
  await page.route("**/api/records/company/c1", route => route.fulfill({ json: company }))
  await page.route("**/api/records/company/c1/outreach", route => route.fulfill({
    json: { people: 0, with_email: 0, signals: [], activity: [] }
  }))
  const sends: { company_research?: boolean }[] = []
  page.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/copilotkit") sends.push(req.postDataJSON())
  })
  await page.goto("/companies?filter=qualified&record=c1")
  return sends
}

async function askAboutCompany(page: Page, fields: Record<string, unknown>) {
  const sends = await openCompany(page, fields)
  await page.getByRole("button", { name: "Ask Assistant", exact: true }).click()
  const panel = page.getByRole("dialog", { name: "Quick chat" })
  const composer = panel.getByRole("textbox")
  await expect(composer).toBeFocused()
  return { panel, composer, sends }
}

test("company research uses bounded saved facts and linked, dated evidence in an editable draft", async ({ page }) => {
  const { composer, panel, sends } = await askAboutCompany(page, {
    ...companyRecords.records[0].fields,
    description: "Runs a freight network. " + "Regional distribution. ".repeat(50),
    business_units: ["Freight", "Cold chain"],
    research_source_url: "https://northwind.example/about",
    research_checked_at: "2026-09-12T08:00:00Z",
    why_now: "Opened a second depot",
    why_now_date: "2026-08",
    why_now_source_url: "https://northwind.example/news/depot",
    account_owner: "PRIVATE OWNER",
    outreach_draft: "PRIVATE OUTREACH",
    email: "person@private.example",
  })
  const draft = await composer.inputValue()
  for (const fact of ["Northwind Logistics", "northwind.example", "Industry: Logistics", "Employees: 450",
    "Location: Rotterdam, NL", "Runs a freight network.", "Freight, Cold chain", "Opened a second depot",
    "Research source: https://northwind.example/about", "Research checked: 2026-09-12",
    "Signal date: 2026-08\n", "Signal source: https://northwind.example/news/depot"]) expect(draft).toContain(fact)
  expect(draft).not.toMatch(/PRIVATE|person@private|Regional distribution\. (Regional distribution\. ){12}/)
  expect(draft.length).toBeLessThan(1100)
  await composer.fill("What changed at Northwind?")
  await composer.press("Escape")
  await expect(panel).toBeHidden()
  expect(new URL(page.url()).pathname).toBe("/companies")
  await page.getByRole("button", { name: "Open quick chat" }).click()
  await expect(composer).toHaveValue("What changed at Northwind?")
  expect(sends).toEqual([])

  await page.route("**/api/copilotkit", route => route.fulfill({
    contentType: "text/event-stream",
    body: 'data: {"conversation_id":"company-chat"}\n\ndata: {"content":"Ask about the new depot."}\n\ndata: [DONE]\n\n',
  }))
  await page.route("**/api/copilotkit/conversations/company-chat", route => route.fulfill({
    json: { conversation: { id: "company-chat", title: "Northwind" }, messages: [
      { id: "one", role: "user", content: "What changed at Northwind?", tool_data: null },
      { id: "two", role: "assistant", content: "Ask about the new depot.", tool_data: null },
    ] },
  }))
  await composer.press("Enter")
  await expect(panel.getByText("Ask about the new depot.")).toBeVisible()
  await composer.fill("Draft a follow-up.")
  await panel.getByRole("button", { name: "Return to Northwind Logistics" }).click()
  await expect(panel).toBeHidden()
  const inspector = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Ask Assistant", exact: true }) })
  await expect(inspector).toContainText("Northwind Logistics")
  const query = new URL(page.url()).searchParams
  expect(query.get("record")).toBe("c1")
  expect(query.get("filter")).toBe("qualified")
  await inspector.getByRole("button", { name: "Close", exact: true }).click()
  await page.getByRole("button", { name: "Open quick chat" }).click()
  await expect(composer).toHaveValue("Draft a follow-up.")
  await expect(panel.getByText("Ask about the new depot.")).toBeVisible()
  expect(sends).toHaveLength(1)
  expect(sends[0].company_research).toBe(true)
  await composer.press("Enter")
  await expect.poll(() => sends.length).toBe(2)
  expect(sends[1]).not.toHaveProperty("company_research")
})

test("sparse records open a short question and omit unusable evidence", async ({ page }) => {
  const { composer, sends } = await askAboutCompany(page, {
    name: "Seaport",
    domain: "unknown",
    source_url: "https://private:pass@seaport.example/report",
    research_source_url: "javascript:alert(1)",
    research_checked_at: "2026-02-31",
    why_now_source_url: "https://seaport.example/docs?access_token=PRIVATE",
    next_action: "Private next step",
  })
  await expect(composer).toHaveValue("What are three first-call questions for Seaport? What should I verify before the call?")
  expect(sends).toEqual([])
})

test("copies the saved company ID for agent tools", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => sessionStorage.setItem("test:clipboard", value) },
    })
  })
  const company = companyRecords.records[0]
  await openCompany(page, company.fields)
  await page.getByRole("button", { name: "Copy company ID" }).click()
  await expect(page.getByText("Company ID copied", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem("test:clipboard"))).toBe(company.id)
})

test("ordinary chat ignores a record handoff from a different workspace", async ({ page }) => {
  await installMocks(page, "dark")
  await page.goto("/companies")
  const launcher = page.getByRole("button", { name: "Open quick chat" })
  await expect(launcher).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("opengtm:quick-chat", { detail: {
      draft: "Foreign workspace brief",
      record: { kind: "company", recordId: "c1", workspaceId: "other-workspace", name: "Foreign company" },
    } }))
  })
  await expect(page.getByRole("dialog", { name: "Quick chat" })).toBeHidden()
  await launcher.click()
  const panel = page.getByRole("dialog", { name: "Quick chat" })
  await expect(panel.getByRole("textbox")).toHaveValue("")
  await expect(panel.getByRole("button", { name: /^Return to / })).toHaveCount(0)
})
