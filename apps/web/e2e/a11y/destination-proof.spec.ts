import { expect, test, type Page } from "@playwright/test"
import { externalRequests, installMocks } from "./helpers"

const stamp = "2026-10-29T09:00:00Z"
const audience = {
  id: "aud-1", name: "Review list", description: "", filters: { _record_type: "person" },
  member_count: 0, refresh_enabled: false, refresh_interval_minutes: 60,
  refreshed_at: null, next_refresh_at: null, refresh_health: "unverified",
  last_refresh_error: null, consecutive_refresh_failures: 0, created_at: stamp, updated_at: stamp
}
const proof = {
  mode: "controlled_live", validated_at: stamp, expires_at: "2026-10-29T09:05:00Z",
  validation_run_id: "crm-check-32", build_sha: "release-57",
  evidence_url: "https://evidence.example.test/checks/32", evidence_sha256: "b".repeat(64)
}
const base = ["authentication", "external_write", "idempotency", "retry_recovery", "tenant_isolation"]
const crm = {
  category: "crm", capabilities: ["outbound", "inbound"], maturity: "beta", certification: null,
  required_checks: [...base, "conflict_policy", "inbound_reconciliation"]
}

async function openSetup(page: Page) {
  await installMocks(page, "light")
  await page.clock.install({ time: new Date(stamp) })
  const writes: string[] = []
  const state = { certificate: proof as typeof proof | null, writes }
  await page.route("**/api/audiences", route => route.fulfill({ json: [audience] }))
  await page.route(url => url.pathname.startsWith("/api/audience-destinations"), route => {
    const request = route.request()
    if (request.method() !== "GET") {
      writes.push(request.url())
      return route.abort()
    }
    const path = new URL(request.url()).pathname
    if (path.endsWith("/types")) return route.fulfill({ json: { types: [
      { ...crm, id: "hubspot" },
      { ...crm, id: "salesforce", maturity: state.certificate ? "supported" : "beta", certification: state.certificate },
      { ...crm, id: "attio", capabilities: ["outbound"], required_checks: base }
    ] } })
    if (path.endsWith("/audience-destinations")) return route.fulfill({ json: [{
      id: "dest-1", name: "Sales team", audience_id: audience.id, destination_type: "salesforce",
      enabled: false, config: {}, field_map: {}, health_status: "unverified", last_error: null,
      latest_run: null, created_at: stamp, updated_at: stamp
    }] })
    return route.fallback()
  })
  await page.goto("/audiences")
  await page.getByRole("tab", { name: "Destinations" }).click()
  await expect(page.getByText("supported", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Add destination" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Destination name").fill("New CRM")
  await dialog.getByLabel("Delivery availability").selectOption("disabled")
  return { dialog, state }
}

test("CRM setup distinguishes inbound callbacks, outbound-only delivery and build proof without sending data", async ({ page }) => {
  const { dialog, state } = await openSetup(page)
  const type = dialog.getByLabel("Destination type")
  await type.selectOption("hubspot")
  await expect(type).toHaveAccessibleDescription(/Beta.*Outbound and inbound callbacks.*Choose Disabled/)
  await expect(dialog.getByLabel("Inbound sync policy")).toBeVisible()
  await dialog.getByText("Required checks (7)").click()
  await expect(dialog.getByText(/inbound reconciliation/)).toBeVisible()
  await type.selectOption("attio")
  await expect(type).toHaveAccessibleDescription(/Beta.*Outbound only/)
  await expect(dialog.getByLabel("Inbound sync policy")).toHaveCount(0)
  await expect(dialog.getByText(/ATTIO_ACCESS_TOKEN/)).toBeVisible()
  await type.selectOption("salesforce")
  await expect(dialog.getByText(/Controlled-live validation expires/)).toContainText("2026-10-29 09:05:00 UTC")
  const link = dialog.getByRole("link", { name: /View evidence/ })
  await expect(link).toHaveAttribute("href", proof.evidence_url)
  await expect(link).toHaveAttribute("rel", /noreferrer/)
  await dialog.getByRole("button", { name: "Review destination" }).click()
  await expect(dialog.getByRole("button", { name: "Create destination" })).toBeEnabled()
  await dialog.getByText("Validation details").click()
  await expect(dialog.getByText(/Run crm-check-32/)).toBeVisible()
  await expect(dialog.getByText(proof.build_sha)).toBeVisible()
  await expect(dialog.getByText(proof.evidence_sha256)).toBeVisible()
  state.certificate = null
  await page.clock.fastForward(301_000)
  await expect(dialog.getByText(/Integration status changed/)).toBeVisible()
  await expect(link).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "Create destination" })).toBeDisabled()
  await dialog.getByRole("button", { name: "Refresh review" }).click()
  await expect(dialog.getByText(/No current controlled-live certificate/)).toBeVisible()
  await expect(page.getByText("supported", { exact: true })).toHaveCount(0)
  expect(state.writes).toEqual([])
  expect(externalRequests(page)).toEqual([])
})

test("unsafe replacement evidence removes cached support and stops creation before a write", async ({ page }) => {
  const { dialog, state } = await openSetup(page)
  await dialog.getByLabel("Destination type").selectOption("salesforce")
  await dialog.getByRole("button", { name: "Review destination" }).click()
  const create = dialog.getByRole("button", { name: "Create destination" })
  await expect(create).toBeEnabled()
  state.certificate = { ...proof, evidence_url: "https://user:password@evidence.example.test" }
  await create.click()
  await expect(dialog.getByRole("alert")).toContainText("No creation request was sent")
  await expect(create).toBeDisabled()
  await expect(dialog.getByText("Supported on this build")).toHaveCount(0)
  await expect(page.getByText("supported", { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole("link", { name: /View evidence/ })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Edit configuration" }).click()
  await expect(dialog.getByLabel("Destination name")).toHaveValue("New CRM")
  await expect(dialog.getByRole("button", { name: "Review destination" })).toBeDisabled()
  state.certificate = null
  await dialog.getByRole("button", { name: "Try catalog again" }).click()
  await expect(dialog.getByText(/No current controlled-live certificate/)).toBeVisible()
  expect(state.writes).toEqual([])
  expect(externalRequests(page)).toEqual([])
})
