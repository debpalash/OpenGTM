import { defineConfig } from "@playwright/test"

const size = { width: 1600, height: 900 }

export default defineConfig({
  testDir: ".",
  outputDir: "../../../../.run/outreach-tour",
  timeout: 60_000,
  use: {
    viewport: size,
    video: { mode: "on", size },
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  },
})
