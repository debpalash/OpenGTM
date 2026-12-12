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

test("a stale Mac shortcut can be removed without clearing another server or a saved session", async ({ page }, testInfo) => {
  await desktop(page, false)
  await page.setViewportSize({ width: 480, height: 720 })
  await page.goto("/connections")
  const stale = "https://stale.example.org"
  const other = "https://another.example.org"
  const requests: string[] = []
  page.on("request", request => {
    if (request.url().startsWith(stale + "/")) requests.push(request.url())
  })
  await page.evaluate(([origin, alternate]) => {
    localStorage.setItem("opengtm.servers", JSON.stringify(["bad entry", origin, alternate]))
    localStorage.setItem("opengtm.last-connection", JSON.stringify({ origin, managed: false }))
    localStorage.setItem("yupcha_token:" + origin, "unchanged")
  }, [stale, other])
  await page.goto("/connections?resume=1")
  await expect(page.getByRole("alert")).toContainText("Could not reach")
  await expect(page.getByRole("button", { name: other, exact: true })).toBeVisible()
  await expect(page.getByText("bad entry")).toHaveCount(0)
  const remove = page.getByRole("button", { name: "Remove stale.example.org from recent connections" })
  await expect(remove).toBeInViewport()
  expect((await remove.boundingBox())!.width).toBeGreaterThanOrEqual(44)
  await page.screenshot({ path: testInfo.outputPath("stale-server.png") })
  await remove.press("Enter")
  await expect(page.getByLabel("Connect to a server")).toBeFocused()
  await expect(page.getByLabel("Connect to a server")).toHaveValue("")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole("button", { name: other, exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: stale, exact: true })).toHaveCount(0)
  expect(await page.evaluate(origin => localStorage.getItem("yupcha_token:" + origin), stale)).toBe("unchanged")
  expect(await page.evaluate(() => localStorage.getItem("opengtm.last-connection"))).toBeNull()
  expect(requests).toEqual([stale + "/auth/setup/status"])
})

test("stopping a failed remote resume keeps the shortcut available for keyboard search", async ({ page }) => {
  await desktop(page, false)
  const origin = "https://offline.example.org"
  await page.goto("/connections")
  await page.evaluate(server => {
    localStorage.setItem("opengtm.servers", JSON.stringify([
      "https://one.example.org", "https://two.example.org", "https://three.example.org", server,
    ]))
    localStorage.setItem("opengtm.last-connection", JSON.stringify({ origin: server, managed: false }))
  }, origin)
  const probes: string[] = []
  page.on("request", request => {
    if (request.url() === origin + "/auth/setup/status") probes.push(request.url())
  })
  await page.goto("/connections?resume=1")
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await page.getByRole("button", { name: "Stop reopening on launch" }).click()
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem("opengtm.last-connection"))).toBeNull()
  await page.reload()
  const shortcut = page.getByRole("button", { name: origin, exact: true })
  await expect(shortcut).toHaveCount(0)
  await page.getByRole("button", { name: /Find all/ }).press("Enter")
  const search = page.getByRole("searchbox")
  await expect(search).toBeFocused()
  await search.fill("OFFLINE")
  await search.press("ArrowDown")
  await expect(shortcut).toBeFocused()
  expect(probes).toHaveLength(2)
})

test("a Windows user can stop a broken engine reopening without losing This computer", async ({ page }, testInfo) => {
  await desktop(page, true)
  await page.goto("/connections")
  await page.evaluate(() => {
    const origin = "http://127.0.0.1:43123"
    localStorage.setItem("opengtm.last-connection", JSON.stringify({ origin, managed: true }))
    localStorage.setItem("opengtm.servers", JSON.stringify([origin, "https://other.example.org"]))
  })
  await page.goto("/connections?resume=1")
  await expect(page.getByRole("alert")).toHaveText("Enable WSL 2.")
  await page.screenshot({ path: testInfo.outputPath("engine-fallback.png") })
  await page.getByRole("button", { name: "Stop reopening on launch" }).click()
  await page.reload()
  await expect(page.getByRole("button", { name: /This computer/ })).toBeEnabled()
  await expect(page.getByRole("button", { name: "https://other.example.org", exact: true })).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem("opengtm.last-connection"))).toBeNull()
})
