import { defineConfig } from "@playwright/test"
import shared from "../../playwright.config"

const server = shared.webServer
if (!server || Array.isArray(server)) throw new Error("Expected the web preview server")

export default defineConfig({
  testDir: ".",
  use: { ...shared.use, screenshot: "only-on-failure" },
  fullyParallel: true,
  workers: shared.workers,
  reporter: [["list"], ["html", { open: "never", outputFolder: "../../playwright-report/clutter" }]],
  outputDir: "../../test-results/clutter",
  webServer: { ...server, cwd: "../..", reuseExistingServer: false },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "phone", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: "narrow", use: { viewport: { width: 320, height: 720 }, hasTouch: true, isMobile: true } }
  ]
})
