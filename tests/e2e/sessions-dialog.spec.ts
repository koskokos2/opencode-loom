import { expect, literal, test } from "./support"

test.describe("Sessions dialog", () => {
  test("opens from the titlebar on Home and lists every session", async ({ page, loom }) => {
    await loom.open()
    await page
      .getByRole("banner", { name: "Titlebar" })
      .getByRole("button", { name: await loom.t("title") })
      .click()
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    await expect(dialog.getByRole("tab", { name: await loom.t("dialog.all") })).toHaveAttribute("aria-selected", "true")
    for (const session of loom.fixture.sessions)
      await expect(dialog.getByRole("button", { name: new RegExp(`^${literal(session.title)}\\b`) })).toBeVisible()
  })

  test("its shortcut opens it from a session, and Escape closes it", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
  })

  test("searching narrows the list to matching sessions", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    const all = dialog.getByRole("tabpanel", { name: await loom.t("dialog.all") })
    await all.getByRole("searchbox", { name: await loom.t("search.titles") }).fill("timeout")
    await expect(all.getByRole("button", { name: /^Investigate request timeouts\b/ })).toBeVisible()
    await expect(all.getByRole("button", { name: /^Update the readme\b/ })).toBeHidden()

    await all.getByRole("button", { name: await loom.t("dialog.clearSearch") }).click()
    await expect(all.getByRole("button", { name: /^Update the readme\b/ })).toBeVisible()
  })

  test("its tabs switch between sessions, pull requests and active work", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })

    const prsTab = dialog.getByRole("tab", { name: await loom.t("dialog.prs") })
    await prsTab.click()
    await expect(prsTab).toHaveAttribute("aria-selected", "true")
    const prs = dialog.getByRole("tabpanel", { name: await loom.t("dialog.prs") })
    await expect(prs.getByRole("option", { name: new RegExp(literal(loom.fixture.pr.title)) })).toBeVisible()

    const activeTab = dialog.getByRole("tab", { name: await loom.t("dialog.active") })
    await activeTab.click()
    await expect(activeTab).toHaveAttribute("aria-selected", "true")
    await expect(dialog.getByRole("tabpanel", { name: await loom.t("dialog.active") })).toBeVisible()
    await expect(prs).toBeHidden()
  })

  test("Inbox groups a PR once, snoozes it independently and opens the review", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Alt+i")
    const inbox = page.getByRole("tabpanel", { name: /Inbox/ })
    const row = inbox.getByRole("option", { name: new RegExp(literal(loom.fixture.pr.title)) })
    await expect(row).toBeVisible()
    await inbox.getByRole("button", { name: "Sessions only" }).click()
    await expect(row).toBeHidden()
    await inbox.getByRole("button", { name: "All", exact: true }).click()
    await row.click({ button: "right" })
    await page.getByText("Until tomorrow", { exact: true }).click()
    await expect(row).toBeHidden()
    await inbox.getByRole("button", { name: "Snoozed", exact: true }).click()
    await expect(row).toBeVisible()
    await inbox.getByRole("button", { name: "Unsnooze" }).click()
    await inbox.getByRole("button", { name: "All", exact: true }).click()
    await row.click()
    await expect(loom.sidePanel.getByRole("heading", { name: loom.fixture.pr.title })).toBeVisible()
  })

  test("choosing a session opens it and closes the dialog", async ({ page, loom }) => {
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    await dialog.getByRole("button", { name: /^Update the readme\b/ }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Update the readme")
  })
})
