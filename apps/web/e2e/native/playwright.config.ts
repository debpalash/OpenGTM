import { defineConfig } from "@playwright/test"

// The UI as the phone apps ship it: built with VITE_OPENGTM_NATIVE (as
// apps/native/scripts/build-ui.mjs does), served from one origin and talking to
// an OpenGTM server on another. `bun run test:native` builds that bundle into
// apps/native/web, the directory `cap sync` copies into the apps, and serves it.
// A server already on the port is reused outside CI, whichever checkout started
// it: set OPENGTM_NATIVE_E2E_PORT when another checkout on this machine may be
// running the suite, or the tests drive that checkout's bundle.
const PORT = Number(process.env.OPENGTM_NATIVE_E2E_PORT) || 4174

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  // Each test owns a backend and a browser context; the suite is small.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  outputDir: "../../test-results/native",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block"
  },
  webServer: {
    command: `bunx vite preview --outDir ../native/web --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: "../..",
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000
  }
})
