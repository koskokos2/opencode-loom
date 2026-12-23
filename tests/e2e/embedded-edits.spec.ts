import { expect, test, type Page } from "@playwright/test"
import { openHost, run, type Tab } from "./embedded-host"

const changes: Tab = { sessionId: "one", directory: "/repo", tab: "changes" }
const pr: Tab = { ...changes, tab: "changes/acme/web/7" }
const value = (now: string) => `@@ -1,4 +1,4 @@\n one\n-const value = 1\n+const value = ${now}\n three\n four\n`
const added = (lines: string[]) => `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`

const setPatch = (page: Page, patch: string) => run(page, (host, next) => (host.patch = next), patch)
const bind = (page: Page, tab: Tab) => run(page, (host, next) => (host.unbind(), host.bind(next)), tab)
const inputs = (page: Page, method: string) =>
  run(
    page,
    (host, name) => host.requests.filter((r) => r.method === name).map((r) => r.input),
    method,
  ) as Promise<unknown> as Promise<Record<string, unknown>[]>
const row = (page: Page, index: number) => page.locator(`[data-idx="${index}"]`)
const pill = (page: Page, text: string) => page.locator(".wcp-sel-pill").getByText(text)
const box = (page: Page) => page.locator(".wcp-inline-input")
async function show(page: Page, tab: Tab, patch: string) {
  await setPatch(page, patch)
  await bind(page, tab)
  await expect(row(page, 0)).toBeVisible()
}
async function refresh(page: Page) {
  await page.getByRole("button", { name: "More options" }).click()
  await page.getByText("Refresh", { exact: true }).click()
}

test("an edit that keeps the line counts replaces the diff, and the hunk staged is the one shown", async ({ page }) => {
  await openHost(page)
  await run(page, (host) => (host.files[0].stamp = "a"), undefined)
  await show(page, changes, value("2"))
  await setPatch(page, value("999"))
  await run(page, (host) => ((host.files[0].stamp = "b"), host.changed("v2")), undefined)
  await expect(row(page, 2)).toContainText("999")
  await row(page, 2).hover()
  await page.locator(".wcp-hunk-stage").click()
  await expect.poll(() => inputs(page, "gitApplyPatch")).toHaveLength(1)
  expect((await inputs(page, "gitApplyPatch"))[0].patch).toContain("+const value = 999")
})

test("a diff read again with nothing new in it keeps the selection and what's typed", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await row(page, 3).locator(".wcp-num").click()
  await pill(page, "Ask agent").click()
  await box(page).fill("Why three?")
  const element = await row(page, 2).elementHandle()
  await run(page, (host) => ((host.files[0].stamp = "touched"), host.changed("v2")), undefined)
  await expect.poll(() => inputs(page, "gitFileDiff")).toHaveLength(2)
  await expect(box(page)).toHaveValue("Why three?")
  expect(await element.evaluate((node) => node.isConnected)).toBe(true)
})

test("part of a diff isn't staged once the file has moved on, even before a poll notices", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await setPatch(page, value("999"))
  await row(page, 2).hover()
  await page.locator(".wcp-hunk-stage").click()
  await expect.poll(() => run(page, (host) => host.toasts.at(-1)?.title, undefined)).toBe("This diff was out of date")
  expect(await inputs(page, "gitApplyPatch")).toEqual([])
  await expect(page.locator(".wcp-busy")).toHaveCount(0)
})

test("part of a diff isn't staged when the file can't be read again", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await run(page, (host) => host.failing.push("gitFileDiff"), undefined)
  await row(page, 2).hover()
  await page.locator(".wcp-hunk-stage").click()
  await expect.poll(() => run(page, (host) => host.toasts.at(-1)?.description, undefined)).toBe("Timed out")
  expect(await inputs(page, "gitApplyPatch")).toEqual([])
})

for (const [name, from, to] of [
  ["up onto", 3, 2],
  ["up from", 2, 0],
  ["down onto", 0, 2],
] as const)
  test(`dragging ${name} an edit drawn as one row takes both its lines`, async ({ page }) => {
    await openHost(page)
    await show(page, changes, value("2"))
    await row(page, from).locator(".wcp-num").hover()
    await page.mouse.down()
    await row(page, to).locator(".wcp-num").hover()
    await page.mouse.up()
    await expect(row(page, 2)).toHaveAttribute("data-selected", "")
    await page.locator(".wcp-sel-pill .wcp-hunk-stage").click()
    await expect.poll(() => inputs(page, "gitApplyPatch")).toHaveLength(1)
    const { patch } = (await inputs(page, "gitApplyPatch"))[0]
    expect(patch).toContain("\n-const value = 1\n+const value = 2\n")
  })

test("Shift-clicking an edit drawn as one row takes both its lines", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await row(page, 3).locator(".wcp-num").click()
  await row(page, 2)
    .locator(".wcp-num")
    .click({ modifiers: ["Shift"] })
  await pill(page, "Attach").click()
  await expect.poll(() => inputs(page, "attachQuote")).toHaveLength(1)
  const { text } = (await inputs(page, "attachQuote"))[0]
  expect(text).toContain("-const value = 1\n2 +const value = 2\n3  three")
})

test("one side selected in split view becomes the whole edit in unified view", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await page.getByRole("button", { name: "Split" }).first().click()
  await row(page, 1).locator(".wcp-num").click()
  await expect(row(page, 2)).not.toHaveAttribute("data-selected", "")
  await page.getByRole("button", { name: "Unified" }).first().click()
  await page.locator(".wcp-sel-pill .wcp-hunk-stage").click()
  await expect.poll(() => inputs(page, "gitApplyPatch")).toHaveLength(1)
  expect((await inputs(page, "gitApplyPatch"))[0].patch).toContain("\n-const value = 1\n+const value = 2\n")
})

test("a comment follows its lines past the same text elsewhere, or moves to the question box", async ({ page }) => {
  const a = ["a() {", "  one", "}"]
  const b = ["b() {", "  two", "}"]
  const away = { ...pr, sessionId: "two" }
  await openHost(page)
  await show(page, pr, added([...a, ...b]))
  await row(page, 5).locator(".wcp-num").click()
  await pill(page, "Comment on PR #7").click()
  await box(page).fill("b() leaks here")
  await bind(page, away)
  await show(page, pr, added(["z() {", "  new", "}", ...a, ...b]))
  await expect(page.locator(".wcp-inline-head-title")).toContainText("#7")
  await bind(page, away)
  await show(page, pr, added(a))
  await expect(page.locator(".wcp-file-ask .wcp-inline-input")).toHaveValue("b() leaks here")
  expect(await inputs(page, "githubCommentLines")).toEqual([])
})

for (const [where, next] of [
  ["the same file", 3],
  ["another file", -1],
] as const)
  test(`a comment that finishes posting leaves the next one started in ${where}`, async ({ page }) => {
    await openHost(page)
    await run(
      page,
      (host, patch) => {
        const file = { status: "M", added: 1, deleted: 1, patch }
        const files = ["a.ts", "b.ts"].map((path) => ({ ...file, path }))
        host.answers.githubPrFiles = { ok: true, output: "", headSha: "a".repeat(40), files, truncated: false }
        host.held.push("githubCommentLines")
      },
      value("2"),
    )
    await bind(page, pr)
    const nums = page.locator(".wcp-num")
    await nums.first().click()
    await pill(page, "Comment on PR #7").click()
    await box(page).fill("first")
    await box(page).press("ControlOrMeta+Enter")
    await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
    await nums.nth(next).click()
    await pill(page, "Comment on PR #7").click()
    // A file's own box takes no text until its last comment has posted.
    if (next < 0) await box(page).fill("second")
    const finish = () =>
      run(
        page,
        (host) =>
          host.reply(host.requests.filter((r) => r.method === "githubCommentLines").at(-1)!, { ok: true, output: "" }),
        undefined,
      )
    await finish()
    await expect.poll(() => run(page, (host) => host.toasts.length, undefined)).toBe(1)
    await expect(box(page)).toHaveValue(next < 0 ? "second" : "")
    await box(page).fill("second")
    await box(page).press("ControlOrMeta+Enter")
    await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(2)
    await finish()
    await expect(box(page)).toHaveCount(0)
  })

test("a question is kept until the message box takes it, and is sent once", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await run(page, (host) => (host.answers.attachQuote = false), undefined)
  await row(page, 3).locator(".wcp-num").click()
  await pill(page, "Ask agent").click()
  await box(page).fill("Why three?")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "attachQuote")).toHaveLength(1)
  await expect(box(page)).toHaveValue("Why three?")
  await run(page, (host) => host.held.push("attachQuote"), undefined)
  await box(page).press("ControlOrMeta+Enter")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "attachQuote")).toHaveLength(2)
  await run(page, (host) => host.reply(host.requests.at(-1)!, true), undefined)
  await expect(box(page)).toHaveCount(0)
  await bind(page, { ...changes, sessionId: "two" })
  await show(page, changes, value("2"))
  await expect(box(page)).toHaveCount(0)
})

test("a question about a file is kept when the message box refuses it", async ({ page }) => {
  await openHost(page)
  await show(page, changes, value("2"))
  await run(page, (host) => (host.answers.attachQuote = false), undefined)
  await page.locator(".wcp-explain-caret").click()
  await page.getByRole("menuitem", { name: "Ask agent" }).click()
  await box(page).fill("What is it for?")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "attachQuote")).toHaveLength(1)
  await expect(box(page)).toHaveValue("What is it for?")
  await run(page, (host) => (host.answers.attachQuote = true), undefined)
  await box(page).press("ControlOrMeta+Enter")
  await expect(box(page)).toHaveCount(0)
})

test("unstaging all of a new file sends a patch that creates it", async ({ page }) => {
  await openHost(page, { view: { mode: "staged" } })
  await run(
    page,
    (host) => (host.files[0] = { ...host.files[0], staged: "A", unstaged: undefined, stagedAdded: 2 }),
    undefined,
  )
  const header = "diff --git a/src/file-0.ts b/src/file-0.ts\nnew file mode 100755\n"
  await show(page, changes, `${header}index 0000000..66a52ee\n--- /dev/null\n+++ b/src/file-0.ts\n${added(["x", "y"])}`)
  await row(page, 0).hover()
  await page.locator(".wcp-hunk-stage").first().click()
  await expect.poll(() => inputs(page, "gitApplyPatch")).toHaveLength(1)
  expect((await inputs(page, "gitApplyPatch"))[0]).toMatchObject({
    target: "unstage",
    patch: `${header}--- /dev/null\n+++ b/src/file-0.ts\n${added(["x", "y"])}`,
  })
})

test("a conflicted file shows its markers without partial staging, or says it has none", async ({ page }) => {
  await openHost(page)
  await run(page, (host) => (host.files[0] = { ...host.files[0], staged: "U", unstaged: "U" }), undefined)
  await show(page, changes, "@@ -1,2 +1,6 @@\n one\n+<<<<<<< HEAD\n C\n+=======\n+B\n+>>>>>>> topic\n")
  await expect(page.locator(".wcp-lines")).toContainText("<<<<<<< HEAD")
  await row(page, 1).locator(".wcp-num").click()
  await expect(pill(page, "Ask agent")).toBeVisible()
  await expect(page.locator(".wcp-hunk-stage, .wcp-hunk-discard")).toHaveCount(0)
  await setPatch(page, "* Unmerged path src/file-0.ts\n")
  await bind(page, { ...changes, sessionId: "two", directory: "/other" })
  await expect(page.locator(".wcp-file-body")).toContainText("merge conflict without conflict markers")
})

test("Refresh reads a commit's files again after a failure, and polls don't", async ({ page }) => {
  const sha = "c".repeat(40)
  await openHost(page, { view: { mode: "unstaged", commit: "all" } })
  await run(
    page,
    (host, head) => {
      const commit = { sha: head, subject: "Add x", author: "t", at: 1 }
      host.answers.gitCommits = { from: "b".repeat(40), head, base: "origin/main", commits: [commit] }
      host.answers.gitRangeFiles = { files: [{ ...host.files[0], staged: "M", stagedAdded: 1 }], total: 1 }
      host.failing.push("gitRangeFiles")
    },
    sha,
  )
  await bind(page, changes)
  await expect(page.locator(".wcp-preview-error")).toHaveText("Timed out")
  await run(page, (host) => host.changed("v2"), undefined)
  await expect.poll(() => inputs(page, "gitChanges").then((all) => all.length)).toBeGreaterThan(1)
  await expect(page.locator(".wcp-preview-error")).toHaveText("Timed out")
  expect(await inputs(page, "gitRangeFiles")).toHaveLength(1)
  await run(page, (host) => (host.failing.length = 0), undefined)
  await page.getByRole("button", { name: "Retry" }).click()
  await expect(row(page, 0)).toBeVisible()
  expect(await inputs(page, "gitRangeFiles")).toHaveLength(2)
})

test("Refresh reads a file's diff again after a failure, and polls don't", async ({ page }) => {
  await openHost(page)
  await run(page, (host) => host.failing.push("gitFileDiff"), undefined)
  await bind(page, changes)
  await expect(page.getByText("Timed out")).toBeVisible()
  await run(page, (host) => host.changed("v2"), undefined)
  await expect.poll(() => inputs(page, "gitChanges").then((all) => all.length)).toBeGreaterThan(1)
  await expect(page.getByText("Timed out")).toBeVisible()
  expect(await inputs(page, "gitFileDiff")).toHaveLength(1)
  await run(page, (host) => (host.failing.length = 0), undefined)
  await refresh(page)
  await expect(row(page, 0)).toBeVisible()
  expect(await inputs(page, "gitFileDiff")).toHaveLength(2)
})
