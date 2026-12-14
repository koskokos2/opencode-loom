import { expect, test } from "./support"

test.describe("git actions", () => {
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
    await expect(activity.getByText(/✓ Pull/)).toBeVisible()
    await activity.getByRole("button", { name: "Failed" }).click()
    await expect(activity.getByText(await loom.t("activity.empty"))).toBeVisible()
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
  })
})
