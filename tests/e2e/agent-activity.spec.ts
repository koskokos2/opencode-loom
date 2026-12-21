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
