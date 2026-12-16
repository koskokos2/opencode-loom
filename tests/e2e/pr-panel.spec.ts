import { expect, literal, test, type Loom } from "./support"

/** Opens the pull request of `web-login`'s branch from its badge in the sidebar; returns the PR panel. */
async function openPr(loom: Loom) {
  await loom.open("ses_login_form")
  const { number, title } = loom.fixture.pr
  await loom.sidebar
    .getByRole("button", { name: /^web-login / })
    .getByRole("button", { name: new RegExp(`^#${number} · .*${literal(title)}$`) })
    .click()
  await expect(loom.sidePanel.getByRole("tab", { name: await loom.t("pr.tabTitle", { number }) })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  return loom.sidePanel.getByRole("tabpanel")
}

test.describe("PR panel", () => {
  test("a queued merge replaces the ready Inbox row until refresh confirms it", async ({ page, loom }) => {
    const panel = await openPr(loom)
    const { number, title } = loom.fixture.pr
    await page.route("**/__loom/rpc/githubMergePullRequest", (route) =>
      route.fulfill({ json: { result: { ok: true, pending: "queued", output: "" } } }),
    )
    await panel.getByRole("button", { name: await loom.t("pr.merge"), exact: true }).click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: await loom.t("pr.squashMerge"), exact: true })
      .click()
    const queued = await loom.t("pr.merge.queued", { number })
    await expect(loom.notifications.getByText(queued)).toBeVisible()
    await expect(loom.notifications.getByText(await loom.t("pr.mergedToast", { number }))).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Alt+i")
    const inbox = page.getByRole("tabpanel", { name: /Inbox/ })
    await expect(inbox.getByText(queued)).toBeVisible()
    await expect(inbox.getByRole("option", { name: new RegExp(literal(title)) })).toHaveCount(1)
    await page.keyboard.press("Escape")
    await page.route("**/__loom/rpc/githubPullRequest", async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      json.result.pr.state = "MERGED"
      await route.fulfill({ json })
    })
    await panel
      .getByRole("button", { name: /Refresh/ })
      .first()
      .click()
    await expect(loom.notifications.getByText(await loom.t("pr.mergedToast", { number }))).toBeVisible()
    await page.keyboard.press("ControlOrMeta+Alt+i")
    await expect(inbox).toBeVisible()
    await expect(inbox.getByRole("option", { name: new RegExp(literal(title)) })).toHaveCount(0)
  })
  test("shows the pull request's title, branch, readiness and reviewer", async ({ loom }) => {
    const panel = await openPr(loom)
    const { pr } = loom.fixture
    await expect(panel.getByRole("heading", { level: 2 }).getByRole("link", { name: pr.title })).toHaveAttribute(
      "href",
      `https://github.com/${pr.repo}/pull/${pr.number}`,
    )
    await expect(panel.getByRole("button", { name: `${pr.branch} → main` })).toBeVisible()
    await expect(panel.getByText(await loom.t("pr.readyToMerge"), { exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: await loom.t("pr.merge"), exact: true })).toBeVisible()
    await expect(
      panel.getByRole("button", { name: new RegExp(`^Bob, ${await loom.t("pr.reviewer.approved")}\\b`) }),
    ).toBeVisible()
  })

  test("lists the checks with a link to their logs", async ({ loom }) => {
    const panel = await openPr(loom)
    await panel.getByRole("tab", { name: new RegExp(`^${await loom.t("pr.tab.checks")}\\b`) }).click()
    await expect(panel.getByText("build-and-test")).toBeVisible()
    await expect(panel.getByRole("link", { name: new RegExp(`^${await loom.t("pr.logs")}`) })).toHaveAttribute(
      "href",
      "https://github.com/acme/web/actions/runs/900/job/501",
    )
  })

  test("shows the conversation: comments and review summaries", async ({ loom }) => {
    const panel = await openPr(loom)
    await panel.getByRole("tab", { name: new RegExp(`^${await loom.t("pr.tab.conversation")}\\b`) }).click()
    const review = panel.getByRole("article").filter({ hasText: "Looks good to me, nice and small." })
    await expect(review).toContainText("bob")
    await expect(review).toContainText(await loom.t("pr.reviewer.approved"))
    await expect(
      panel.getByRole("article").filter({ hasText: "Could the form remember the last email used?" }),
    ).toContainText("carol")
  })
})
