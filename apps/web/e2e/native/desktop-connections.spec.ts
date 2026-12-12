import { expect, test, type Page } from "@playwright/test"
import { startBackend } from "./backend"

test.use({ viewport: { width: 980, height: 740 }, isMobile: false, hasTouch: false })

// Run the packaged UI with a stand-in Electron bridge and a loopback test server.
async function desktop(page: Page, windows: boolean) {
  await page.route(url => url.protocol.startsWith("http") && url.hostname !== "127.0.0.1", route => route.abort())
  await page.route("https://api.github.com/**", route => route.fulfill({ status: 503 }))
  await page.addInitScript(isWindows => {
    Object.assign(window, { openGTMDesktop: {
      windows: isWindows, mac: !isWindows, localEngine: isWindows,
      installServer: () => { throw new Error("Unexpected SSH installation") },
      onInstallProgress: () => () => {},
      startEngine: () => { throw new Error("Error invoking remote method 'opengtm:start': Error: Enable WSL 2.") },
    } })
  }, windows)
}

test("a launcher network error never probes the bundled UI as a server", async ({ page }) => {
  await desktop(page, false)
  await page.route("https://api.github.com/**", route => route.abort())
  const probes: string[] = []
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/auth/setup/status") probes.push(request.url())
  })
  await page.goto("/")
  await expect(page.getByLabel("Connect to a server")).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(probes).toEqual([])
})

test("Windows offers one local destination and a usable server fallback if WSL fails", async ({ page }, testInfo) => {
  await desktop(page, true)
  await page.addInitScript(() => {
    localStorage.setItem("opengtm.servers", JSON.stringify(["http://127.0.0.1:43123", "https://gtm.example.org"]))
  })
  await page.goto("/connections")
  await expect(page.getByText("http://127.0.0.1:43123")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "https://gtm.example.org" })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("windows-connections.png") })
  await page.getByRole("button", { name: /This computer.*WSL 2/ }).click()
  await expect(page.getByRole("alert")).toHaveText("Enable WSL 2.")
  const address = page.getByLabel("Connect to a server")
  await address.fill("https://gtm.example.com/overview?token=do-not-display")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await address.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("Enter just the server address, https://gtm.example.com")
  await address.fill("http://gtm.example.com")
  await address.press("Enter")
  await expect(page.getByRole("alert")).toContainText("HTTPS")
})

test("Mac keeps a failed destination editable and can retry without installing a server", async ({ page }, testInfo) => {
  await desktop(page, false)
  const backend = await startBackend()
  try {
    await page.addInitScript(origin => {
      localStorage.setItem("opengtm.last-connection", JSON.stringify({ origin, managed: false }))
    }, backend.origin)
    await page.route(backend.origin + "/auth/setup/status", route => route.fulfill({
      contentType: "text/html", body: "<html>private proxy response</html>", headers: { "access-control-allow-origin": "*" },
    }), { times: 1 })
    await page.goto("/connections?resume=1")
    await expect(page.getByRole("alert")).toContainText("OpenGTM setup status")
    await expect(page.getByRole("button", { name: /This computer/ })).toHaveCount(0)
    await expect(page.getByLabel("Connect to a server")).toHaveValue(backend.origin)
    await page.getByRole("button", { name: "Install on a server via SSH" }).click()
    await expect(page.getByRole("heading", { name: "Install on a server" })).toBeVisible()
    await page.getByRole("button", { name: "Connections" }).click()
    await page.screenshot({ path: testInfo.outputPath("mac-retry.png") })
    await page.getByRole("button", { name: "Connect", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  } finally { await backend.stop() }
})
