import { expect, literal, test } from "./support"

test.describe("sidebar", () => {
  test("above the tab target only a session whose composer was cleared can unload", async ({ page, loom }) => {
    const extras = Array.from({ length: 45 }, (_, i) => ({
      ...loom.fixture.sessions[0],
      id: `ses_extra_${i}`,
      title: `Older session ${i}`,
      minutesAgo: 500 + i,
    }))
    await page.route("**/__loom/fixture", (route) =>
      route.fulfill({ json: { ...loom.fixture, sessions: [...loom.fixture.sessions, ...extras] } }),
    )
    await loom.open("ses_timeout")
    const composer = page.getByRole("textbox", { name: "Message", exact: true })
    await composer.fill("unsent")
    await page.evaluate(
      (ids) => {
        const host = (window as unknown as { loomHost: { openSession: (id: string, focus: boolean) => void } }).loomHost
        for (const id of ids) host.openSession(id, false)
      },
      extras.map((row) => row.id),
    )
    await loom.sidebar.getByRole("button", { name: "Update the readme", exact: true }).click()
    const tabs = () =>
      page.evaluate(() => (window as unknown as { loomHost: { openTabs: () => string[] } }).loomHost.openTabs())
    expect(await tabs()).toHaveLength(47)
    await composer.fill("temporary")
    await composer.clear()
    await loom.sidebar.getByRole("button", { name: "Investigate request timeouts", exact: true }).click()
    await expect.poll(tabs).toEqual(["ses_timeout", ...extras.map((row) => row.id)])
  })

  test("an incompatible list falls back to the host, keeps search available and recovers on remount", async ({
    page,
    loom,
  }) => {
    await loom.open("ses_timeout")
    const builtin = loom.sidebar.locator(".host-builtin-list")
    const remount = (compatible: boolean) =>
      builtin.evaluate((node, ok) => {
        const replacement = node.cloneNode(true) as HTMLElement
        replacement.classList.toggle("min-h-0", ok)
        node.replaceWith(replacement)
      }, compatible)
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("private draft")
    await remount(false)
    await expect(builtin).toBeVisible()
    await expect(loom.sidebar.locator(".wts-left")).toHaveCount(0)
    await loom.notifications.getByRole("button", { name: await loom.t("diagnostics.title") }).click()
    const report = page.getByRole("dialog", { name: await loom.t("diagnostics.title") })
    await expect(report).toContainText(await loom.t("diagnostics.detached"))
    await report.getByRole("button", { name: await loom.t("diagnostics.copy") }).click()
    const text = await page.evaluate(() =>
      (window as unknown as { loomHost: { outside: { copied: string[] } } }).loomHost.outside.copied.at(-1),
    )
    expect(text).toContain(`${await loom.t("diagnostics.drafts")}: 1`)
    for (const secret of [
      "private draft",
      loom.fixture.root,
      loom.fixture.sessions[0].title,
      "ses_timeout",
      loom.fixture.pr.repo,
    ])
      expect(text).not.toContain(secret)
    await page.keyboard.press("Escape")
    await page.keyboard.press("ControlOrMeta+Shift+E")
    await expect(page.getByRole("dialog", { name: await loom.t("title") })).toBeVisible()
    await page.keyboard.press("Escape")
    await remount(true)
    await expect(loom.sidebar.locator(".wts-left[data-ready]")).toHaveCount(1)
    await expect(builtin).toBeHidden()
  })
  test("lists each folder with its sessions, newest first", async ({ loom }) => {
    await loom.open()
    await expect(loom.sidebar).toMatchAriaSnapshot(`
      - button /^api main/
      - button "Investigate request timeouts"
      - button "Refactor the HTTP client"
      - button /^docs main/
      - button "Rewrite the install guide"
      - button /^web main/
      - button "Update the readme"
      - button /^web-login /
      - button "Build the login form"
      - button "Polish error copy"
    `)
  })

  test("shows a folder's branch, working-copy changes, pull request and commits to pull", async ({ loom }) => {
    await loom.open()
    const login = loom.sidebar.getByRole("button", { name: /^web-login / })
    await expect(login).toContainText(loom.fixture.pr.branch)
    const changed = `${await loom.t("git.changes", { count: 2 })} · ${await loom.t("changes")}`
    await expect(login.getByRole("button", { name: changed })).toBeVisible()
    await expect(
      login.getByRole("button", {
        name: new RegExp(`^#${loom.fixture.pr.number} · .*${literal(loom.fixture.pr.title)}$`),
      }),
    ).toBeVisible()

    const behind = `${await loom.t("git.behind", { count: 1 })} · ${await loom.t("git.pull")}`
    await expect(
      loom.sidebar.getByRole("button", { name: /^api main/ }).getByRole("button", { name: behind }),
    ).toBeVisible()
  })

  test("collapsing a folder hides its sessions and expanding shows them again", async ({ loom }) => {
    await loom.open()
    const folder = loom.sidebar.getByRole("button", { name: /^web-login / })
    const sessions = ["Build the login form", "Polish error copy"].map((title) =>
      loom.sidebar.getByRole("button", { name: title, exact: true }),
    )

    await folder.click()
    for (const session of sessions) await expect(session).toBeHidden()
    await expect(loom.sidebar.getByRole("button", { name: "Update the readme", exact: true })).toBeVisible()

    await folder.click()
    for (const session of sessions) await expect(session).toBeVisible()
  })

  test("searching filters sessions by title", async ({ loom }) => {
    await loom.open()
    await loom.sidebar.getByRole("searchbox", { name: await loom.t("search.titles") }).fill("client")
    await expect(loom.sidebar.getByRole("button", { name: "Refactor the HTTP client", exact: true })).toBeVisible()
    await expect(loom.sidebar.getByRole("button", { name: "Update the readme", exact: true })).toBeHidden()
    await expect(loom.sidebar.getByRole("button", { name: "Build the login form", exact: true })).toBeHidden()
  })

  test("clicking a session opens it", async ({ page, loom }) => {
    await loom.open("ses_timeout")
    await loom.sidebar.getByRole("button", { name: "Update the readme", exact: true }).click()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Update the readme")
  })

  test("the activity strip's first mark is centred over the folder icons", async ({ loom }) => {
    await loom.open("ses_timeout")
    const strip = loom.sidebar.locator(".wts-strip")
    const middle = (selector: string) =>
      loom.sidebar
        .locator(selector)
        .first()
        .evaluate((node) => {
          const { left, width } = node.getBoundingClientRect()
          return left + width / 2
        })
    await expect(strip.locator(".wts-pr-mark").first()).toBeVisible()
    const column = await middle(".wts-worktree-row .wts-folder-icon")
    expect(await middle(".wts-strip .wts-pr-mark")).toBeCloseTo(column, 1)
    // The fixture's sessions are idle, so stand in for the session marks.
    for (const mark of ["wts-strip-wait", "wts-spinner", "wts-dot wts-dot-unread"]) {
      await strip.evaluate((node, name) => {
        node.querySelector("[data-stand-in]")?.remove()
        const button = document.createElement("button")
        button.className = "wts-strip-group"
        button.dataset.standIn = ""
        const child = document.createElement("span")
        child.className = name
        button.append(child)
        node.prepend(button)
      }, mark)
      expect(await middle("[data-stand-in] > span"), mark).toBeCloseTo(column, 1)
    }
  })

  test("marks that take each other's place are centred in slots of the same width", async ({ page, loom }) => {
    await loom.open("ses_timeout")
    const slot = (name: string, html: string) =>
      page.evaluate(
        ({ parent, mark }) => {
          const box = document.createElement("div")
          box.className = parent
          box.style.cssText = "position: fixed; width: max-content; margin: 0; padding: 0"
          box.innerHTML = mark
          document.body.append(box)
          const { left, width } = box.getBoundingClientRect()
          const glyph = box.querySelector("[data-glyph]")!.getBoundingClientRect()
          box.remove()
          return { width, middle: glyph.left + glyph.width / 2 - left }
        },
        { parent: name, mark: html },
      )
    const spinner = '<span class="wts-spinner" style="animation: none" data-glyph></span>'
    const waiting = '<span class="wts-attention"><svg width="14" height="14" data-glyph></svg></span>'
    const unread = '<span class="wts-unread-count"><span class="wts-dot wts-dot-unread" data-glyph></span></span>'
    expect(await slot("wts-folder-status", waiting)).toEqual({ width: 14, middle: 7 })
    expect(await slot("wts-folder-status", unread)).toEqual({ width: 14, middle: 7 })
    const running = await slot("wts-folder-status", spinner)
    expect(running.width - running.middle).toBe(7)
    expect(await slot("wts-more", waiting)).toEqual({ width: 12, middle: 6 })
    expect(await slot("wts-more", unread)).toEqual({ width: 12, middle: 6 })
    expect(await slot("wts-git-run-status", spinner)).toEqual({ width: 14, middle: 7 })
  })
})
