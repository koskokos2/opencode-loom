import { test, expect } from "./support"

type Events = { setActive: (ids: string[]) => void; emit: (type: string, data: Record<string, unknown>) => void }

test("only confirmed edits collide, and creating a worktree needs an explicit move", async ({ page, loom }) => {
  await loom.open("ses_timeout")
  const edit = async (id: string, tool = "edit", success = true) =>
    page.evaluate(
      ({ sessionID, name, ok }) => {
        const { emit } = (window as unknown as { loomHost: Events }).loomHost
        const call = { sessionID, id: "call" }
        emit("session.tool.input.started", { ...call, name })
        emit("session.tool.called", { ...call, input: { filePath: "src/login.ts" } })
        emit(ok ? "session.tool.success" : "session.tool.failed", {
          ...call,
          executed: true,
          metadata: { diff: "@@ -8,2 +8,2 @@\n original\n-old\n+new" },
        })
      },
      { sessionID: id, name: tool, ok: success },
    )
  const warning = loom.sidebar.locator(".wts-collision")
  await edit("ses_login_form")
  await edit("ses_readme")
  await edit("ses_login_copy", "read")
  await edit("ses_login_copy", "edit", false)
  await expect(warning).toHaveCount(0)
  await edit("ses_login_copy")
  await edit("ses_login_copy")
  await expect(warning).toHaveCount(1)
  await expect(loom.notifications.getByText(/Agents edited/)).toHaveCount(1)
  await page.keyboard.press("ControlOrMeta+Alt+i")
  await page.getByRole("option", { name: /Agents edited the same lines/ }).click()
  const compare = page.getByRole("dialog", { name: "Compare edits" })
  await expect(compare).toContainText("Shared line numbers: 9")
  await compare.getByRole("button", { name: "Move", exact: true }).last().click()
  await page.getByRole("option", { name: "Create a new worktree" }).click()
  const moves = () => page.evaluate(() => (window as unknown as { loomHost: { moves: string[] } }).loomHost.moves)
  expect(await moves()).toEqual([])
  await page.getByRole("button", { name: "Create and move" }).click()
  const source = loom.fixture.folders.login
  await expect.poll(moves).toEqual([`create:${source}:HEAD`, `move:ses_login_copy:${source}-new`])
  await expect(warning).toHaveCount(0)
})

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
