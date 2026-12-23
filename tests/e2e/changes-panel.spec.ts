import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, type Loom } from "./support"

/** Opens the login session's Git changes from the session's panel menu; returns the panel's file list. */
async function openChanges(loom: Loom) {
  await loom.open("ses_login_form")
  const title = await loom.t("changes.title")
  await loom.session.getByRole("toolbar").getByRole("button", { name: title }).click()
  await expect(loom.sidePanel.getByRole("tab", { name: title })).toHaveAttribute("aria-selected", "true")
  // The file list is the panel's own sidebar.
  return loom.sidePanel.getByRole("tabpanel").getByRole("complementary")
}

test.describe("Changes panel", () => {
  test("Inbox retries a failed rocket draft without committing and clears the failure", async ({ loom, page }) => {
    const files = await openChanges(loom)
    await page.route(
      "**/__loom/rpc/gitDraftCommit",
      (route) => route.fulfill({ json: { result: { ok: false, message: "", output: "Generation failed" } } }),
      { times: 1 },
    )
    await files.getByRole("button", { name: await loom.t("changes.commit.ship") }).click()
    await expect(loom.notifications.getByText(await loom.t("changes.commit.draftFailed"))).toBeVisible()
    await page.keyboard.press("ControlOrMeta+Alt+i")
    const row = page.getByRole("tabpanel", { name: /Inbox/ }).getByText(await loom.t("changes.retryDraft"))
    await row.click()
    await expect(files.getByRole("textbox", { name: await loom.t("changes.commit.placeholder") })).toHaveValue(
      "Draft from the e2e model",
    )
    expect(await loom.git("login", "diff", "--cached", "--name-only")).toBe("src/app.ts\nsrc/session.ts")
    await page.keyboard.press("ControlOrMeta+Alt+i")
    await expect(page.getByRole("tabpanel", { name: /Inbox/ })).toBeVisible()
    await expect(row).toHaveCount(0)
  })
  test("Full width in the commit field leaves staged changes and HEAD alone", async ({ loom, page }) => {
    const files = await openChanges(loom)
    const before = await loom.git("login", "rev-parse", "HEAD")
    await files.getByRole("checkbox", { name: "src/app.ts" }).click()
    await expect(files.getByText(await loom.plural("changes.commit.staged", 1), { exact: true })).toBeVisible()
    const field = files.getByRole("textbox", { name: await loom.t("changes.commit.placeholder") })
    await field.fill("Keyboard commit")
    await field.press("ControlOrMeta+Alt+f")
    await expect(page.getByRole("button", { name: await loom.t("panel.exitFullWidth") })).toBeVisible()
    expect(await loom.git("login", "rev-parse", "HEAD")).toBe(before)
    expect(await loom.git("login", "diff", "--cached", "--name-only")).toBe("src/app.ts")
    await field.press("ControlOrMeta+Shift+Enter")
    await expect.poll(() => loom.git("login", "log", "-1", "--format=%s", "@{upstream}")).toBe("Keyboard commit")
  })
  test("lists the working copy's changed files and shows their diff", async ({ loom }) => {
    const files = await openChanges(loom)
    await expect(files.getByRole("checkbox", { name: "src/app.ts" })).toBeVisible()
    await expect(files.getByRole("checkbox", { name: "src/session.ts" })).toBeVisible()
    await expect(loom.sidePanel.getByRole("button", { name: await loom.t("changes.modeLabel") })).toContainText(
      await loom.t("changes.mode.unstaged"),
    )
    // Both files' diffs: the edited line and the new file's only line.
    await expect(loom.sidePanel.getByText("'three'")).toBeVisible()
    await expect(loom.sidePanel.getByText("export const session = { user: 'alice' }")).toBeVisible()
  })

  test("staging a file moves it from unstaged to staged", async ({ page, loom }) => {
    const files = await openChanges(loom)
    await files.getByRole("checkbox", { name: "src/app.ts" }).click()

    await expect(files.getByRole("checkbox", { name: "src/app.ts" })).toBeHidden()
    await expect(files.getByRole("checkbox", { name: "src/session.ts" })).toBeVisible()
    await expect(files.getByText(await loom.plural("changes.commit.staged", 1), { exact: true })).toBeVisible()
    expect(await loom.git("login", "diff", "--cached", "--name-only")).toBe("src/app.ts")

    await loom.sidePanel.getByRole("button", { name: await loom.t("changes.modeLabel") }).click()
    await page.getByRole("menuitemradio", { name: new RegExp(`^${await loom.t("changes.mode.staged")}\\b`) }).click()
    await expect(files.getByRole("checkbox", { name: "src/app.ts" })).toBeVisible()
    await expect(files.getByRole("checkbox", { name: "src/session.ts" })).toBeHidden()
  })

  test("committing the staged file creates a commit", async ({ loom }) => {
    const files = await openChanges(loom)
    await files.getByRole("checkbox", { name: "src/app.ts" }).click()
    await expect(files.getByText(await loom.plural("changes.commit.staged", 1), { exact: true })).toBeVisible()

    await files.getByRole("textbox", { name: await loom.t("changes.commit.placeholder") }).fill("Spell out app3")
    await files.getByRole("button", { name: new RegExp(`^${await loom.t("changes.commit.commit")}\\b(?! &)`) }).click()

    await expect(
      loom.notifications.getByRole("status").filter({ hasText: await loom.t("changes.commit.committed") }),
    ).toBeVisible()
    expect(await loom.git("login", "log", "-1", "--format=%s")).toBe("Spell out app3")
    expect(await loom.git("login", "status", "--porcelain")).toBe("?? src/session.ts")
    await expect(files.getByText(await loom.t("changes.commit.nothingStaged"), { exact: true })).toBeVisible()
  })

  test("the rocket stages everything, drafts a message, then commits and pushes", async ({ loom }) => {
    const files = await openChanges(loom)
    await files.getByRole("button", { name: await loom.t("changes.commit.ship") }).click()

    await expect(
      loom.notifications.getByRole("status").filter({ hasText: await loom.t("changes.commit.committedAndPushed") }),
    ).toBeVisible()
    expect(await loom.git("login", "log", "-1", "--format=%s")).toBe("Draft from the e2e model")
    expect(await loom.git("login", "diff", "--name-only", "HEAD~1", "HEAD")).toBe("src/app.ts\nsrc/session.ts")
    expect(await loom.git("login", "status", "--porcelain")).toBe("")
    expect(await loom.git("login", "rev-parse", "@{upstream}")).toBe(await loom.git("login", "rev-parse", "HEAD"))
  })

  test("the rocket leaves a nested repository out and says so", async ({ loom }) => {
    execFileSync("git", ["init", "-q", join(loom.fixture.folders.login, "tools/nested")])
    writeFileSync(join(loom.fixture.folders.login, "tools/nested/file.txt"), "inside\n")
    const files = await openChanges(loom)
    await files.getByRole("button", { name: await loom.t("changes.commit.ship") }).click()
    await expect(loom.notifications.getByText(await loom.plural("changes.stage.nested", 1))).toBeVisible()
    await expect(
      loom.notifications.getByRole("status").filter({ hasText: await loom.t("changes.commit.committedAndPushed") }),
    ).toBeVisible()
    expect(await loom.git("login", "diff", "--name-only", "HEAD~1", "HEAD")).toBe("src/app.ts\nsrc/session.ts")
    expect(await loom.git("login", "status", "--porcelain")).toBe("?? tools/")
  })
})
