import { expect, literal, test } from "./support"

test.describe("sidebar", () => {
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
})
