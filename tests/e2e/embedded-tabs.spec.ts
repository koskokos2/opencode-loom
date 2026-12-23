import { expect, test, type Page } from "@playwright/test"
import { openHost, run, type Tab } from "./embedded-host"

const first: Tab = { sessionId: "one", directory: "/repo", tab: "changes" }
const others: Tab[] = [
  { ...first, sessionId: "two" },
  { ...first, directory: "/other" },
]
async function show(page: Page, tab: Tab) {
  await run(page, (host, next) => (host.unbind(), host.bind(next)), tab)
  await expect(page.locator(".wcp-explain-main").first()).toBeVisible()
  await expect(page.getByText("after", { exact: true }).first()).toBeVisible()
}

test("an unsent line comment comes back on its lines, in its own tab only", async ({ page }) => {
  await openHost(page)
  await show(page, first)
  await page.locator(".wcp-num").last().click()
  await page.locator(".wcp-sel-pill").getByText("Ask agent").click()
  await page.locator(".wcp-inline-input").fill("Why three?")
  for (const other of others) {
    await show(page, other)
    await expect(page.locator(".wcp-inline-comment")).toHaveCount(0)
  }
  await run(page, (host) => (host.patch = "@@ -1,4 +1,4 @@\n zero\n one\n-before\n+after\n three\n"), undefined)
  await show(page, first)
  await expect(page.locator(".wcp-inline-input")).toHaveValue("Why three?")
  await expect(page.locator(".wcp-inline-comment")).toBeVisible()
  // Discarding it is final.
  await page.locator(".wcp-inline-input").press("Escape")
  await expect(page.locator(".wcp-inline-comment")).toHaveCount(0)
  await show(page, others[0])
  await show(page, first)
  await expect(page.locator(".wcp-inline-comment")).toHaveCount(0)
})

test("a comment whose lines are gone keeps its text in the file's question box", async ({ page }) => {
  await openHost(page)
  await show(page, first)
  await page.locator(".wcp-num").last().click()
  await page.locator(".wcp-sel-pill").getByText("Ask agent").click()
  await page.locator(".wcp-inline-input").fill("Why three?")
  await run(page, (host) => (host.patch = "@@ -1,2 +1,2 @@\n one\n-before\n+after\n"), undefined)
  await show(page, others[0])
  await show(page, first)
  await expect(page.locator(".wcp-file-ask .wcp-inline-input")).toHaveValue("Why three?")
  await expect(page.locator(".wcp-inline-comment")).toHaveCount(1)
})

test("a PR comment that posted while its tab was away isn't offered again", async ({ page }) => {
  const pr = { ...first, tab: "changes/acme/web/7" }
  await openHost(page)
  await show(page, pr)
  await page.locator(".wcp-num").last().click()
  await page.locator(".wcp-sel-pill").getByText("Comment on PR #7").click()
  await page.locator(".wcp-inline-input").fill("Why three?")
  await page.locator(".wcp-inline-input").press("ControlOrMeta+Enter")
  await expect
    .poll(() => run(page, (host) => host.requests.some((r) => r.method === "githubCommentLines"), undefined))
    .toBe(true)
  await show(page, others[0])
  // It's still posting, so the text is kept in case that fails.
  await show(page, pr)
  await expect(page.locator(".wcp-inline-input")).toHaveValue("Why three?")
  await run(
    page,
    (host) =>
      host.deliver({ kind: "lateComment", text: "Something else", path: "src/file-0.ts", line: 3, side: "RIGHT" }),
    undefined,
  )
  await expect(page.locator(".wcp-inline-input")).toHaveValue("Why three?")
  await run(
    page,
    (host) => host.deliver({ kind: "lateComment", text: "Why three?", path: "src/file-0.ts", line: 3, side: "RIGHT" }),
    undefined,
  )
  await expect(page.locator(".wcp-inline-comment")).toHaveCount(0)
  await show(page, others[0])
  await show(page, pr)
  await expect(page.locator(".wcp-inline-comment")).toHaveCount(0)
})

test("a late draft fills the box unless something else was typed meanwhile", async ({ page }) => {
  await openHost(page)
  await show(page, first)
  const box = page.locator(".wcp-commit textarea:visible")
  await box.fill("wip")
  await page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible").click()
  await expect
    .poll(() => run(page, (host) => host.requests.find((r) => r.method === "gitDraftCommit")?.input, undefined))
    .toMatchObject({ typed: "wip" })
  await show(page, first)
  await expect(box).toHaveValue("wip")
  await run(page, (host) => host.deliver({ kind: "lateMessage", message: "Add search", typed: "wip" }), undefined)
  await expect(box).toHaveValue("Add search")
  await box.fill("Mine")
  await run(page, (host) => host.deliver({ kind: "lateMessage", message: "Other", typed: "Add search" }), undefined)
  await run(page, (host) => host.deliver({ kind: "lateMessage", message: "", typed: "nothing" }), undefined)
  await expect(box).toHaveValue("Mine")
})

for (const late of [false, true])
  test(`a draft never replaces a message changed meanwhile, but can be used${late ? " after its tab was left" : ""}`, async ({
    page,
  }) => {
    await openHost(page)
    await show(page, first)
    const box = page.locator(".wcp-commit textarea:visible")
    await box.fill("wip")
    await page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible").click()
    await box.fill("Mine")
    if (late) {
      await show(page, first)
      await run(page, (host) => host.deliver({ kind: "lateMessage", message: "Add search", typed: "wip" }), undefined)
    } else
      await run(
        page,
        (host) => {
          const request = host.requests.find((r) => r.method === "gitDraftCommit")!
          host.reply(request, { ok: true, output: "", message: "Add search" })
        },
        undefined,
      )
    await expect.poll(() => run(page, (host) => host.toasts.at(-1)?.actions, undefined)).toEqual(["Use draft"])
    await expect(box).toHaveValue("Mine")
    expect(await run(page, (host) => host.toasts.at(-1)?.draft, undefined)).toBe("Add search")
    // The host hands the draft back, also to a page drawn after the notice.
    await show(page, first)
    await expect(box).toHaveValue("Mine")
    await run(page, (host) => host.deliver({ kind: "useDraft", message: "Add search" }), undefined)
    await expect(box).toHaveValue("Add search")
    await show(page, others[1])
    await expect(box).toHaveValue("")
    await show(page, first)
    await expect(box).toHaveValue("Add search")
  })

test("a list cut short names what its controls reach, and the rocket says why it stops", async ({ page }) => {
  await openHost(page, { files: 2, total: 30_000 })
  await show(page, first)
  await expect(page.locator(".wcp-commit-link:visible")).toHaveText("Stage the listed files")
  await page.getByRole("button", { name: "More options" }).click()
  await expect(page.locator(".wcp-more-danger")).toHaveText("Discard changes in the listed files")
  await page.keyboard.press("Escape")
  await page.locator(".wcp-commit-ship:visible").click()
  await expect
    .poll(() => run(page, (host) => host.toasts.at(-1)?.description, undefined))
    .toContain("Only 2 of 30,000 changed files are listed")
  expect(await run(page, (host) => host.requests.map((r) => r.method), undefined)).not.toContain("checkShipping")
})

for (const slow of [false, true])
  test(`a draft is left out once its changes were committed${slow ? ", also when that commit finishes later" : ""}`, async ({
    page,
  }) => {
    await openHost(page)
    await run(
      page,
      (host) => {
        host.files[0].staged = "M"
        host.answers.gitCommit = { ok: true, output: "", committed: true }
      },
      undefined,
    )
    await show(page, first)
    const answer = (method: string, value: object) =>
      run(page, (host, [name, reply]) => host.reply(host.requests.filter((r) => r.method === name).at(-1)!, reply), [
        method,
        value,
      ] as const)
    const asked = (method: string) =>
      expect.poll(() => run(page, (host, name) => host.requests.some((r) => r.method === name), method)).toBe(true)
    const titles = () => run(page, (host) => host.toasts.map((toast) => toast.title), undefined)
    const box = page.locator(".wcp-commit textarea:visible")
    const button = page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible")
    if (slow) await run(page, (host) => host.held.push("gitCommit"), undefined)
    await button.click()
    await asked("gitDraftCommit")
    await box.fill("Mine")
    await box.press("ControlOrMeta+Enter")
    await asked("gitCommit")
    const draft = { ok: true, output: "", message: "Stale" }
    if (slow) {
      await answer("gitDraftCommit", draft)
      await answer("gitCommit", { ok: true, output: "", committed: true })
    }
    await expect(box).toHaveValue("")
    if (!slow) await answer("gitDraftCommit", draft)
    await expect(button).toBeEnabled()
    await expect(box).toHaveValue("")
    expect(await titles()).toEqual(["Committed"])
    // The next one has nothing in its way.
    await button.click()
    await expect
      .poll(() => run(page, (host) => host.requests.filter((r) => r.method === "gitDraftCommit").length, undefined))
      .toBe(2)
    await answer("gitDraftCommit", { ...draft, message: "Fresh" })
    await expect(box).toHaveValue("Fresh")
  })

test("a draft the host found outdated leaves the box alone and says why", async ({ page }) => {
  await openHost(page)
  await run(
    page,
    (host) => (host.answers.gitDraftCommit = { ok: true, output: "", message: "Stale", outdated: true }),
    undefined,
  )
  await show(page, first)
  await page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible").click()
  await expect
    .poll(() => run(page, (host) => host.toasts.map((toast) => toast.title), undefined))
    .toEqual(["Draft left out"])
  await expect(page.locator(".wcp-commit textarea:visible")).toHaveValue("")
})
