import { defineConfig, devices } from "@playwright/test"

const port = Number(process.env.LOOM_E2E_PORT ?? 5310)

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  // Every test rebuilds the one fixture the dev server serves, so tests run one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    launchOptions: { executablePath: process.env.LOOM_CHROMIUM },
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1500, height: 900 },
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1500, height: 900 } } }],
  webServer: {
    command: "bunx vite --config tests/e2e/vite.config.ts",
    // Let Vite exit and remove the server's fixtures before Playwright kills the process group.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    cwd: new URL("../..", import.meta.url).pathname,
    url: `http://localhost:${port}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
})
