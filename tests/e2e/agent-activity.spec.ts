import { test, expect } from "./support"

type Events = { setActive: (ids: string[]) => void; emit: (type: string, data: Record<string, unknown>) => void }

test("preview follows live tools without navigating, pins and dismisses", async ({ page, loom }) => {
  await loom.open("ses_timeout")
  const row = loom.sidebar.locator(".wts-session-row").filter({ hasText: "Build the login form" })
  await page.evaluate(() => {
    const { emit, setActive } = (window as unknown as { loomHost: Events }).loomHost
    const sessionID = "ses_login_form"
    setActive([sessionID])
    emit("session.step.ended", { sessionID, files: ["src/login.ts"], tokens: { input: 12, output: 40 }, cost: 0.04 })
    emit("session.tool.input.started", { sessionID, id: "call", name: "shell" })
  })
  // The PR line shifts all following rows as the initial Git status arrives.
  await expect(loom.sidebar.getByRole("button", { name: /^web-login #7/ })).toBeVisible()
  await row.hover()
  const preview = page.getByRole("dialog", { name: "Agent activity" })
  await expect(preview).toContainText("Running shell")
  await expect(preview).toContainText("52 input/output tokens")
  await row.locator(".wts-spinner").click()
  await page.mouse.move(0, 0)
  await preview.locator("summary").click()
  await expect(preview).toContainText("src/login.ts")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Investigate request timeouts")
  await page.keyboard.press("Escape")
  await expect(preview).toBeHidden()
  await row.click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Build the login form")
})
