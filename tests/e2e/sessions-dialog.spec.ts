import { expect, literal, test } from "./support"

test.describe("Sessions dialog", () => {
  test("All combines PR filters, finds worktrees and invokes a scoped command", async ({ page, loom }) => {
    await loom.open("ses_timeout")
    await expect(loom.sidebar.getByRole("button", { name: /^web-login #7/ })).toBeVisible()
    await page.getByRole("button", { name: "Commands", exact: true }).click()
    await page.getByRole("menuitem", { name: "Search Loom", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    const field = dialog.getByRole("searchbox")
    const rows = dialog.locator(".wts-palette-row")
    await field.fill("repo:web pr:ready @reviewer #7")
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText("#7 · Add login form")
    await field.fill("pr:failed #7")
    await expect(rows).toHaveCount(0)
    await field.fill("branch:login has:changes")
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText("web-login")
    await field.fill("has:unpushed")
    await expect(rows).toContainText("docs")
    await page.keyboard.press("ControlOrMeta+w")
    await page.getByRole("button", { name: "Commands", exact: true }).click()
    await page.getByRole("menuitem", { name: "Loom commands", exact: true }).click()
    await expect(field).toHaveValue("> ")
    await field.fill("> switch repo:api")
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText("Switch branch · api")
    await field.fill("> pull repo:api")
    await expect(rows).toHaveCount(1)
    await expect(rows).toHaveAttribute("data-wts-highlight", "")
    await field.press("Enter")
    await expect(dialog).toBeHidden()
    await expect.poll(() => loom.git("api", "log", "-1", "--format=%s")).toBe("Raise the request timeout")
  })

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

  test("a PR snoozed before its branch details load stays snoozed once they do", async ({ page, loom }) => {
    const details = "**/__loom/rpc/githubBranchPullRequests"
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(details, async (route) => {
      await held
      await route.continue()
    })
    const loaded = page.waitForResponse(details)
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Alt+i")
    const inbox = page.getByRole("tabpanel", { name: /Inbox/ })
    const row = inbox.getByRole("option", { name: new RegExp(literal(loom.fixture.pr.title)) })
    await row.click({ button: "right" })
    await page.getByText(await loom.t("inbox.update"), { exact: true }).click()
    await expect(row).toBeHidden()

    release()
    await loaded
    // The sidebar shows the pull request only once the details are in.
    await expect(loom.sidebar.getByRole("button", { name: /^web-login #7/ })).toBeVisible()
    await expect(row).toBeHidden()
    await inbox.getByRole("button", { name: "Snoozed", exact: true }).click()
    await expect(row).toBeVisible()
  })

  test("a click right after wheel scrolling opens the row that scrolled under the pointer", async ({ page, loom }) => {
    await page.setViewportSize({ width: 1000, height: 380 })
    await loom.open("ses_login_form")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    const dialog = page.getByRole("dialog", { name: await loom.t("title") })
    const list = dialog.locator(".wts-list")
    const rows = list.locator(".wts-session-row")
    await expect(rows.first()).toBeVisible()
    const box = (await rows.first().boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const under = () =>
      page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest(".wts-session-row")?.getAttribute("title"),
        at,
      )
    await page.mouse.move(at.x, at.y)
    const before = await under()
    await page.mouse.wheel(0, box.height)
    await expect.poll(under).not.toBe(before)
    // An update elsewhere in the list must not make the click look late.
    await list.evaluate((element) => element.append(document.createElement("span")))
    const title = (await under())!
    await page.mouse.down()
    await page.mouse.up()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title)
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
