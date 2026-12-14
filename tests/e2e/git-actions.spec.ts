import { expect, test } from "./support"

test.describe("git actions", () => {
  test("Git activity shows searchable local history before the first Loom action", async ({ page, loom }) => {
    await loom.open("ses_timeout")
    await loom.sidebar.getByRole("button", { name: /^api main/ }).click({ button: "right" })
    const title = await loom.t("activity.title")
    await page.getByText(title, { exact: true }).click()
    const activity = page.getByRole("dialog", { name: title })
    const search = activity.getByRole("searchbox")
    const clone = activity.getByRole("button", { name: /Clone .*Git reflog/ })
    await expect(clone).toBeVisible()
    await search.fill("No such change")
    await expect(activity.getByText(await loom.t("activity.empty"))).toBeVisible()
    await search.fill("initial")
    await clone.click()
    await expect(activity.getByText("Initial commit", { exact: true })).toBeVisible()
    await activity.getByRole("button", { name: await loom.t("activity.copySha") }).click()
    expect(
      await page.evaluate(
        () => (window as unknown as { loomHost: { outside: { copied: string[] } } }).loomHost.outside.copied,
      ),
    ).toEqual([await loom.git("api", "rev-parse", "HEAD")])
  })

  test("a backup can be opened from the filtered timeline and restored without leaving it", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    const directory = loom.fixture.folders.login
    const status = await loom.git("login", "status", "--porcelain")
    const folder = loom.sidebar.getByRole("button", { name: /^web-login / })
    await folder.click({ button: "right" })
    const title = await loom.t("activity.title")
    await page.getByText(title, { exact: true }).click()
    const activity = page.getByRole("dialog", { name: title })
    await activity.getByRole("button", { name: /Backups 0/ }).click()
    await expect(activity.getByText(await loom.t("activity.noBackups"))).toBeVisible()
    const discarded = await page.request.post("/__loom/rpc/gitDiscardAll", { data: { directory } })
    expect(await discarded.json()).toMatchObject({ result: { ok: true } })
    await activity.getByRole("button", { name: await loom.t("prs.refresh") }).click()
    await activity.getByRole("button", { name: await loom.t("activity.inspect") }).click()
    const preview = page.getByRole("dialog", { name: await loom.t("activity.restoreTitle") })
    await expect(preview.getByRole("heading", { name: /Unstaged 1/ })).toBeVisible()
    await expect(preview.getByRole("heading", { name: /Untracked 1/ })).toBeVisible()
    await preview.getByRole("button", { name: await loom.t("activity.restore"), exact: true }).click()
    await expect(activity.getByText(await loom.t("activity.applied"))).toBeVisible()
    expect(await loom.git("login", "status", "--porcelain")).toBe(status)
  })

  test("a saved checkpoint shows only the incoming commit and its diff after a pull", async ({ page, loom }) => {
    await loom.open("ses_timeout")
    const open = async () => {
      await page.keyboard.press("ControlOrMeta+Alt+i")
      await page.getByRole("button", { name: "Since I last looked" }).click()
    }
    const since = page.getByRole("dialog", { name: "Since I last looked" })
    await open()
    await since.getByRole("button", { name: "Save checkpoint" }).click()
    await loom.sidebar
      .getByRole("button", { name: /^api main/ })
      .getByRole("button", { name: `${await loom.t("git.behind", { count: 1 })} · ${await loom.t("git.pull")}` })
      .click()
    await expect(
      loom.notifications.getByRole("status").filter({ hasText: await loom.plural("git.pulledFiles", 1) }),
    ).toBeVisible()
    await open()
    await expect(since).toContainText("Raise the request timeout")
    await expect(since).not.toContainText("Initial commit")
    await since.getByText(/src\/timeout.ts/).click()
    await expect(since).toContainText("+export const timeoutMs")
  })
  test("pulling a folder that is behind updates it and reports what changed", async ({ loom }) => {
    await loom.open("ses_timeout")
    const folder = loom.sidebar.getByRole("button", { name: /^api main/ })
    const pull = folder.getByRole("button", {
      name: `${await loom.t("git.behind", { count: 1 })} · ${await loom.t("git.pull")}`,
    })
    await pull.click()

    await expect(
      loom.notifications.getByRole("status").filter({ hasText: await loom.plural("git.pulledFiles", 1) }),
    ).toBeVisible()
    await expect(pull).toBeHidden()
    expect(await loom.git("api", "log", "-1", "--format=%s")).toBe("Raise the request timeout")
    await folder.click({ button: "right" })
    await loom.sidebar
      .page()
      .getByText(await loom.t("activity.title"), { exact: true })
      .click()
    const activity = loom.sidebar.page().getByRole("dialog", { name: await loom.t("activity.title") })
    await expect(activity.getByRole("button", { name: /^Pull / })).toHaveCount(1)
    await activity.getByRole("button", { name: "Failed" }).click()
    await expect(activity.getByText(await loom.t("activity.noFailures"))).toBeVisible()
  })

  test("a pull that stops on a conflict keeps its dialog open with git's output", async ({ page, loom }) => {
    await loom.open("ses_guide")
    const folder = loom.sidebar.getByRole("button", { name: /^docs main/ })
    await folder
      .getByRole("button", { name: `${await loom.t("git.behind", { count: 1 })} · ${await loom.t("git.pull")}` })
      .click()

    const dialog = page.getByRole("dialog", { name: await loom.t("git.title.pull") })
    await expect(dialog.getByText("CONFLICT (content): Merge conflict in guide.md", { exact: true })).toBeVisible()
    await expect(dialog.getByText(/Automatic merge failed/)).toBeVisible()
    await expect(dialog.getByRole("button", { name: await loom.t("git.fixInSession") })).toBeVisible()

    await dialog.getByRole("button", { name: await loom.t("git.hideOutput") }).click()
    await expect(dialog.getByText(/Automatic merge failed/)).toBeHidden()
    await dialog.getByRole("button", { name: await loom.t("git.showOutput") }).click()
    await expect(dialog.getByText(/Automatic merge failed/)).toBeVisible()

    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect(await loom.git("docs", "status", "--porcelain")).toBe("UU guide.md")
    await page.keyboard.press("ControlOrMeta+Alt+i")
    await page.getByRole("option", { name: /docs · Pull/ }).click()
    await expect(dialog.getByText(/Automatic merge failed/)).toBeVisible()
  })
})
