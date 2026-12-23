import { expect, test, type Page } from "@playwright/test"
import { openHost, run, type Tab } from "./embedded-host"

const changes: Tab = { sessionId: "one", directory: "/repo", tab: "changes" }
const pr: Tab = { ...changes, tab: "changes/acme/web/7" }
const context = (count: number) => Array.from({ length: count }, (_, i) => ` line ${i}\n`).join("")
/** Two one-line edits, drawn as rows 1–2 and 7–8, with context rows between and after them. */
const patch = (value: number) =>
  `@@ -1,8 +1,8 @@\n one\n-const value = 1\n+const value = ${value}\n${context(4)}-const other = 1\n+const other = 2\n end\n`

const inputs = (page: Page, method: string) =>
  run(
    page,
    (host, name) => host.requests.filter((r) => r.method === name).map((r) => r.input),
    method,
  ) as Promise<unknown> as Promise<Record<string, unknown>[]>
const file = (page: Page, path = "src/file-0.ts") => page.locator(`.wcp-diff [data-path="${path}"]`)
const row = (page: Page, index: number, path?: string) => file(page, path).locator(`[data-idx="${index}"]`)
const pill = (page: Page, text: string) => page.locator(".wcp-sel-pill").getByText(text)
const box = (page: Page) => page.locator(".wcp-inline-input")
const selected = (page: Page) => page.locator("[data-selected]")
async function show(page: Page, tab: Tab, next: string, path?: string) {
  await run(page, (host, text) => (host.patch = text), next)
  await run(page, (host, value) => (host.unbind(), host.bind(value)), tab)
  await expect(row(page, 0, path)).toBeVisible()
}
const edit = (page: Page, next: string, version = "v2") =>
  run(
    page,
    (host, [text, stamp]) => {
      host.patch = text
      host.files[0].stamp = stamp
      host.changed(stamp)
    },
    [next, version],
  )
async function write(page: Page, index: number, text: string, button = "Ask agent", path?: string) {
  await row(page, index, path).locator(".wcp-num").first().click()
  await pill(page, button).click()
  await box(page).fill(text)
}
/** A PR tab with two files as GitHub lists them. */
async function showPr(page: Page) {
  await run(
    page,
    (host, text) => {
      const files = ["a.ts", "b.ts"].map((path) => ({ path, status: "M", added: 2, deleted: 2, patch: text }))
      const ok = { ok: true, output: "" }
      host.answers.githubPrFiles = { ...ok, headSha: "a".repeat(40), files, truncated: false }
      host.answers.githubViewedFiles = { ...ok, files: { "a.ts": "UNVIEWED", "b.ts": "UNVIEWED" } }
      host.answers.githubSetViewed = ok
      host.answers.githubCommentLines = ok
    },
    patch(2),
  )
  await show(page, pr, patch(2), "a.ts")
  await expect(page.locator(".wcp-viewed").first()).toBeVisible()
}

test("an edit under an open comment leaves someone typing a commit message there", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "question")
  const commit = page.locator(".wcp-commit textarea:visible")
  await commit.click()
  await page.keyboard.type("fix: ")
  await edit(page, patch(3))
  await expect(row(page, 2)).toContainText("3")
  await page.keyboard.type("the parser")
  await expect(commit).toHaveValue("fix: the parser")
  await expect(box(page)).toHaveValue("question")
})

test("an edit under the comment being typed keeps its cursor", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "hello world")
  await box(page).evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(5, 5))
  await edit(page, patch(3))
  await expect(row(page, 2)).toContainText("3")
  await expect(box(page)).toBeFocused()
  await page.keyboard.type(" big")
  await expect(box(page)).toHaveValue("hello big world")
})

test("a comment stays on its own line when an edit lands where the line was", async ({ page }) => {
  const [before, after] = [
    "@@ -1,3 +1,3 @@\n one\n two\n three\n-const value = 1\n+const value = 2\n",
    "@@ -1,5 +1,5 @@\n zero\n-const alpha = 1\n+const alpha = 2\n one\n two\n three\n-const value = 1\n+const value = 2\n",
  ]
  await openHost(page)
  await show(page, changes, before)
  await write(page, 1, "about two")
  await edit(page, after)
  await expect(row(page, 2)).toContainText("alpha")
  await expect(selected(page)).toHaveCount(1)
  await expect(selected(page)).toContainText("two")
  await expect(box(page)).toHaveValue("about two")
})

test("staging another hunk keeps the comment being written", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "question")
  await row(page, 2).hover()
  await page.locator(".wcp-hunk-stage").first().click()
  await expect.poll(() => inputs(page, "gitApplyPatch")).toHaveLength(1)
  await expect(page.locator(".wcp-busy")).toHaveCount(0)
  await edit(page, `@@ -1,7 +1,7 @@\n one\n const value = 2\n${context(4)}-const other = 1\n+const other = 2\n end\n`)
  await expect(row(page, 0)).toHaveCount(0)
  await expect(box(page)).toHaveValue("question")
  await expect(selected(page)).toContainText("line 2")
})

for (const text of ["", "long comment"])
  test(`the first click below ${text ? "an unsent comment" : "an empty comment box"} counts`, async ({ page }) => {
    await openHost(page)
    await showPr(page)
    await write(page, 2, text, "Comment on PR #7", "a.ts")
    await file(page, "b.ts").locator(".wcp-viewed input").click()
    await expect.poll(() => inputs(page, "githubSetViewed")).toHaveLength(1)
    expect((await inputs(page, "githubSetViewed"))[0]).toMatchObject({ path: "b.ts", viewed: true })
    if (text) await expect(box(page)).toHaveValue(text)
    else await expect(box(page)).toHaveCount(0)
  })

test("collapsing a file keeps the comment written in it", async ({ page }) => {
  await openHost(page)
  await showPr(page)
  await write(page, 2, "long comment", "Comment on PR #7", "a.ts")
  const viewed = file(page, "a.ts").locator(".wcp-viewed input")
  await viewed.click()
  await expect(box(page)).toHaveCount(0)
  await viewed.click()
  await expect(box(page)).toHaveValue("long comment")
})

test("other lines can be used while a comment waits, and it comes back after", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "first")
  await row(page, 9).locator(".wcp-num").click()
  await expect(box(page)).toHaveCount(0)
  await expect.poll(() => run(page, (host) => host.toasts.at(-1)?.title, undefined)).toBe("Unsent comment kept")
  await pill(page, "Ask agent").click()
  await expect(box(page)).toHaveValue("")
  await box(page).fill("second")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "attachQuote").then((all) => all.map((i) => i.comment))).toEqual(["second"])
  await expect(box(page)).toHaveValue("first")
  await expect(selected(page)).toContainText("line 2")
  await row(page, 6)
    .locator(".wcp-num")
    .click({ modifiers: ["Shift"] })
  await expect(selected(page)).toHaveCount(2)
  await expect(box(page)).toHaveValue("first")
})

test("a question about one file waits while another file is asked about", async ({ page }) => {
  await openHost(page, { files: 2 })
  await show(page, changes, patch(2))
  const ask = async (path: string) => {
    await file(page, path).locator(".wcp-explain-caret").click()
    await page.getByRole("menuitem", { name: "Ask agent" }).click()
  }
  await ask("src/file-0.ts")
  await box(page).fill("about the first")
  await ask("src/file-1.ts")
  await expect(file(page, "src/file-1.ts").locator(".wcp-inline-input")).toHaveValue("")
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect(file(page, "src/file-0.ts").locator(".wcp-inline-input")).toHaveValue("about the first")
})

test("a comment comes back with its view, also when the diffs are the same", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "question")
  const pick = async (name: string) => {
    await page.locator(".wcp-mode-button").click()
    await page.getByRole("menuitemradio", { name }).click()
  }
  await pick("Uncommitted")
  await expect(row(page, 5)).toBeVisible()
  await expect(box(page)).toHaveCount(0)
  await pick("Unstaged")
  await expect(box(page)).toHaveValue("question")
  await expect(selected(page)).toContainText("line 2")
})

test("a comment on a line from a closed stretch stays in sight when the file changes", async ({ page }) => {
  const long = (value: number) => `@@ -1,42 +1,42 @@\n top\n-const value = 1\n+const value = ${value}\n${context(40)}`
  await openHost(page)
  await show(page, changes, long(2))
  await page.locator(".wcp-gap-label").click()
  await write(page, 22, "typed")
  await edit(page, long(3))
  await expect(row(page, 2)).toContainText("3")
  await expect(box(page)).toHaveValue("typed")
  await expect(selected(page)).toContainText("line 19")
})

test("keys used by an input method neither close nor send a comment", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "にほん")
  for (const key of ["Escape", "Enter"])
    await box(page).evaluate(
      (field, name) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: name,
            isComposing: true,
            metaKey: name === "Enter",
            bubbles: true,
            cancelable: true,
          }),
        ),
      key,
    )
  await expect(box(page)).toHaveValue("にほん")
  expect(await inputs(page, "attachQuote")).toEqual([])
})

test("Escape outside a comment keeps its text, and inside it closes the box", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "question")
  await page.locator(".wcp-commit textarea:visible").press("Escape")
  await expect(box(page)).toHaveValue("question")
  await box(page).press("Escape")
  await expect(box(page)).toHaveCount(0)
})

test("a diff stays up when a newer version can't be read", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await write(page, 5, "question")
  await run(page, (host) => host.failing.push("gitFileDiff"), undefined)
  await edit(page, patch(3))
  await expect(page.locator(".wcp-outdated")).toHaveAttribute("title", "Timed out")
  await expect(row(page, 2)).toContainText("2")
  await expect(box(page)).toHaveValue("question")
  // It tries once more by itself.
  await expect.poll(() => inputs(page, "gitFileDiff").then((all) => all.length)).toBe(3)
  await expect(page.locator(".wcp-outdated")).toBeVisible()
  await run(page, (host) => (host.failing.length = 0), undefined)
  await page.locator(".wcp-outdated").getByRole("button", { name: "Retry" }).click()
  await expect(row(page, 2)).toContainText("3")
  await expect(page.locator(".wcp-outdated")).toHaveCount(0)
})

test("a failed read of another view never shows the last view's diff", async ({ page }) => {
  await openHost(page)
  await show(page, changes, patch(2))
  await run(page, (host) => host.failing.push("gitFileDiff"), undefined)
  await page.locator(".wcp-mode-button").click()
  await page.getByRole("menuitemradio", { name: "Uncommitted" }).click()
  await expect(file(page).getByText("Timed out")).toBeVisible()
  await expect(row(page, 0)).toHaveCount(0)
})

test("Git changes comments on the branch's PR and marks files viewed once its commits match", async ({ page }) => {
  const [head, base] = ["c".repeat(40), "b".repeat(40)]
  await openHost(page, { view: { mode: "unstaged", commit: "all" } })
  await run(
    page,
    (host, [headSha, baseSha]) => {
      const commits = [{ sha: headSha, subject: "Add x", added: 1, deleted: 1 }]
      host.answers.gitCommits = { from: baseSha, head: headSha, base: "origin/main", baseSha, commits }
      host.answers.gitRangeFiles = { files: [{ ...host.files[0], staged: "M", stagedAdded: 1 }], total: 1 }
      host.answers.githubViewedFiles = { ok: true, output: "", files: { "src/file-0.ts": "UNVIEWED" } }
      host.answers.githubCommentLines = { ok: true, output: "" }
    },
    [head, base],
  )
  await show(page, changes, patch(2))
  await row(page, 5).locator(".wcp-num").click()
  await expect(pill(page, "Ask agent")).toBeVisible()
  await expect(page.getByRole("button", { name: "Comment on PR" })).toHaveCount(0)
  const tell = (headSha: string) =>
    run(
      page,
      (host, value) => {
        const ref = { repo: "acme/web", branch: "topic", base: "main", number: 7, title: "Add x", url: "https://x" }
        host.deliver({ kind: "branchPr", pr: { ...ref, state: "open", id: "PR_7", ...value } })
      },
      { headSha, baseSha: base },
    )
  await tell("d".repeat(40))
  await expect(page.getByRole("button", { name: "Comment on PR" })).toBeDisabled()
  await tell(head)
  await expect(page.locator(".wcp-viewed")).toBeVisible()
  await pill(page, "Comment on PR #7").click()
  await box(page).fill("Why?")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
  expect((await inputs(page, "githubCommentLines"))[0]).toMatchObject({
    repo: "acme/web",
    number: 7,
    commitId: head,
    path: "src/file-0.ts",
    line: 5,
    side: "RIGHT",
    body: "Why?",
  })
})

test("taking new commits keeps the comment being written", async ({ page }) => {
  const [one, two] = ["a".repeat(40), "d".repeat(40)]
  await openHost(page)
  await showPr(page)
  await write(page, 5, "typed", "Comment on PR #7", "a.ts")
  await run(
    page,
    (host, [headSha, text]) => {
      const files = [{ path: "a.ts", status: "M", added: 2, deleted: 2, patch: text }]
      host.answers.githubPrFiles = { ok: true, output: "", headSha, files, truncated: false }
      host.deliver({ kind: "prUpdate", id: 1, pr: { headSha, review: { id: "PR_7", headSha } } })
    },
    [two, patch(3)],
  )
  await page.locator(".wcp-preview-update").click()
  await expect(row(page, 2, "a.ts")).toContainText("3")
  await expect(box(page)).toHaveValue("typed")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
  expect((await inputs(page, "githubCommentLines"))[0]).toMatchObject({ commitId: two, line: 5 })
  expect(one).not.toBe(two)
})

test("two comments on one file both go out, in the order they were written", async ({ page }) => {
  await openHost(page)
  await showPr(page)
  await run(page, (host) => host.held.push("githubCommentLines"), undefined)
  const sent = () => inputs(page, "githubCommentLines").then((all) => all.map((input) => input.body))
  for (const [index, text] of [
    [2, "first"],
    [5, "second"],
  ] as const) {
    await write(page, index, text, "Comment on PR #7", "a.ts")
    await box(page).press("ControlOrMeta+Enter")
    await expect(box(page)).toBeDisabled()
  }
  expect(await sent()).toEqual(["first"])
  const answer = () =>
    run(
      page,
      (host) =>
        host.reply(host.requests.filter((r) => r.method === "githubCommentLines").slice(-1)[0], {
          ok: true,
          output: "",
        }),
      undefined,
    )
  await answer()
  await expect.poll(sent).toEqual(["first", "second"])
  await answer()
  await expect(box(page)).toHaveCount(0)
})

for (const text of ["", "about the other file"])
  test(`a comment whose lines change ${text ? "says it waits for an open question" : "takes the place of an empty question"}`, async ({
    page,
  }) => {
    await openHost(page, { files: 2 })
    await show(page, changes, patch(2))
    await file(page, "src/file-1.ts").locator(".wcp-explain-caret").click()
    await page.getByRole("menuitem", { name: "Ask agent" }).click()
    const question = page.locator(".wcp-file-ask .wcp-inline-input")
    await question.fill(text)
    await row(page, 2).locator(".wcp-num").click()
    await pill(page, "Ask agent").click()
    await page.locator(".wcp-lines .wcp-inline-input").fill("long comment")
    await edit(page, patch(3))
    const toast = () => run(page, (host) => host.toasts.map((t) => t.title), undefined)
    if (text) {
      await expect.poll(toast).toEqual(["Unsent comment kept"])
      await expect(question).toHaveValue(text)
      await page.locator(".wcp-file-ask").getByRole("button", { name: "Cancel" }).click()
    }
    await expect(file(page).locator(".wcp-file-ask .wcp-inline-input")).toHaveValue("long comment")
    await expect.poll(toast).toContain("Your comment lost its place")
  })

/** Picks what Git changes shows, by how its name starts. */
async function pickView(page: Page, name: RegExp) {
  await page.locator(".wcp-mode-button").click()
  if (name.test("All commits")) await page.getByRole("menuitem", { name: "Commits" }).click()
  await page.getByRole("menuitemradio", { name }).first().click()
  await expect(page.locator(".wcp-mode-button")).toHaveText(name)
}
/** Gives the branch commits up to `head`, which changed these files. */
const commitTo = (page: Page, head: string, paths = ["src/file-0.ts"]) =>
  run(
    page,
    (host, [sha, list]) => {
      const from = "b".repeat(40)
      const commits = [{ sha, subject: "Add x", author: "t", at: 1 }]
      host.answers.gitCommits = { from, head: sha, base: "origin/main", baseSha: from, commits }
      const committed = { ...host.files[0], unstaged: undefined, staged: "M", stagedAdded: 1 }
      host.answers.gitRangeFiles = { files: list.map((path) => ({ ...committed, path })), total: list.length }
    },
    [head, paths] as const,
  )
const [newest, newer] = ["c".repeat(40), "d".repeat(40)]

test("a comment on commits comes back after another view of the working copy", async ({ page }) => {
  await openHost(page, { view: { mode: "unstaged", commit: "all" } })
  await commitTo(page, newest)
  await run(page, (host) => (host.files[0].staged = "M"), undefined)
  await show(page, changes, patch(2))
  await write(page, 5, "about line 2")
  await pickView(page, /^\s*Staged/)
  await expect(row(page, 0)).toBeVisible()
  await expect(box(page)).toHaveCount(0)
  await pickView(page, /^\s*All commits/)
  await expect(box(page)).toHaveValue("about line 2")
  await expect(selected(page)).toContainText("line 2")
})

test("commits whose files can't be read say so, and are read once more", async ({ page }) => {
  await openHost(page, { view: { mode: "unstaged", commit: "all" } })
  await commitTo(page, newest)
  await show(page, changes, patch(2))
  await commitTo(page, newer, ["src/file-0.ts", "src/new.ts"])
  await run(page, (host) => (host.failing.push("gitRangeFiles"), host.changed("v2")), undefined)
  const notice = page.locator(".wcp-unlisted")
  await expect(notice).toContainText("Couldn't read the latest commits")
  await expect.poll(() => inputs(page, "gitRangeFiles")).toHaveLength(3)
  await expect(notice).toBeVisible()
  await run(page, (host) => (host.failing.length = 0), undefined)
  await notice.getByRole("button", { name: "Retry" }).click()
  await expect(file(page, "src/new.ts")).toBeVisible()
  await expect(notice).toHaveCount(0)
})

for (const [name, change, diff] of [
  ["a lockfile", { path: "yarn.lock" }, undefined],
  ["a deleted file", { unstaged: "D", unstagedAdded: 0 }, undefined],
  ["a binary file", { path: "a.bin", binary: true }, { patch: "", binary: true, tooLarge: false, newSize: 2 }],
] as const)
  test(`a question about ${name} comes back with its tab`, async ({ page }) => {
    const path = "path" in change ? change.path : "src/file-0.ts"
    const bind = (tab: Tab) => run(page, (host, value) => (host.unbind(), host.bind(value)), tab)
    await openHost(page)
    await run(
      page,
      (host, [values, answer]) => {
        Object.assign(host.files[0], values)
        if (answer) host.answers.gitFileDiff = answer
      },
      [change, diff] as const,
    )
    await bind(changes)
    await file(page, path).locator(".wcp-explain-caret").click()
    await page.getByRole("menuitem", { name: "Ask agent" }).click()
    await box(page).fill("why?")
    await bind({ ...changes, sessionId: "two" })
    await expect(file(page, path)).toBeVisible()
    await expect(box(page)).toHaveCount(0)
    await bind(changes)
    await expect(file(page, path).locator(".wcp-file-ask .wcp-inline-input")).toHaveValue("why?")
  })

test("another comment can be written in a file while one is posting", async ({ page }) => {
  await openHost(page)
  await showPr(page)
  await run(page, (host) => host.held.push("githubCommentLines"), undefined)
  await write(page, 2, "first", "Comment on PR #7", "a.ts")
  await box(page).press("ControlOrMeta+Enter")
  await expect(box(page)).toBeDisabled()
  await row(page, 5, "a.ts").locator(".wcp-num").click()
  await pill(page, "Comment on PR #7").click()
  await expect(box(page)).toBeFocused()
  await page.keyboard.type("second")
  await run(
    page,
    (host) => host.reply(host.requests.filter((r) => r.method === "githubCommentLines")[0], { ok: true, output: "" }),
    undefined,
  )
  await expect.poll(() => run(page, (host) => host.toasts.length, undefined)).toBeGreaterThan(0)
  await expect(box(page)).toHaveValue("second")
  await expect(box(page)).toBeFocused()
  await expect(box(page)).toBeEnabled()
})

test("a comment is never posted on a lookalike of its lines", async ({ page }) => {
  const guarded = (name: string, body = "    run()") =>
    [`function ${name}() {`, "  try {", body, "  } catch {", "    return null", "  }", "}"].map((line) => `+${line}\n`)
  const all = (...blocks: string[][]) => `@@ -0,0 +1,${blocks.flat().length} @@\n${blocks.flat().join("")}`
  await openHost(page)
  await show(page, pr, all(guarded("load"), guarded("save")))
  await write(page, 4, "load should log", "Comment on PR #7")
  await run(page, (host, value) => (host.unbind(), host.bind(value)), { ...pr, sessionId: "two" })
  await show(page, pr, all(guarded("load", "    go()"), guarded("save")))
  await expect(page.locator(".wcp-file-ask .wcp-inline-input")).toHaveValue("load should log")
  await expect(page.locator(".wcp-sel-bar-row:not(.wcp-file-ask)")).toHaveCount(0)
  const titles = () => run(page, (host) => host.toasts.map((toast) => toast.title), undefined)
  await expect.poll(titles).toContain("Your comment lost its place")
})

test("a comment waits to be posted until the newest commit's diff is on screen", async ({ page }) => {
  const tell = (headSha: string) =>
    run(
      page,
      (host, head) => {
        const ref = { repo: "acme/web", branch: "topic", base: "main", number: 7, title: "Add x", url: "https://x" }
        const open = { ...ref, state: "open", id: "PR_7", headSha: head, baseSha: "b".repeat(40) }
        host.deliver({ kind: "branchPr", pr: open })
      },
      headSha,
    )
  await openHost(page, { view: { mode: "unstaged", commit: "all" } })
  await commitTo(page, newest)
  await run(page, (host) => (host.answers.githubCommentLines = { ok: true, output: "" }), undefined)
  await show(page, changes, patch(2))
  await tell(newest)
  await write(page, 5, "about line 2", "Comment on PR #7")
  const post = page.locator(".wcp-inline-actions .wcp-sel-primary")
  await expect(post).toBeEnabled()

  await commitTo(page, newer)
  await run(page, (host) => (host.held.push("gitFileDiff"), host.changed("v2")), undefined)
  await tell(newer)
  await expect.poll(() => inputs(page, "gitFileDiff")).toHaveLength(2)
  await expect(post).toBeDisabled()
  await box(page).press("ControlOrMeta+Enter")
  await run(
    page,
    (host, text) =>
      host.reply(host.requests.filter((r) => r.method === "gitFileDiff")[1], {
        patch: `@@ -1,9 +1,10 @@\n+zero\n${text.split("\n").slice(1).join("\n")}`,
        binary: false,
        tooLarge: false,
      }),
    patch(2),
  )
  await expect(post).toBeEnabled()
  await expect(box(page)).toHaveValue("about line 2")
  await post.click()
  await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
  expect((await inputs(page, "githubCommentLines"))[0]).toMatchObject({ commitId: newer, line: 6 })
})

for (const [where, path, index] of [
  ["another file", "b.ts", 2],
  ["other lines of the file", "a.ts", 5],
] as const)
  for (const late of [true, false])
    test(`posting a comment keeps an unsent one with the same text on ${where}${late ? " after its tab was left" : ""}`, async ({
      page,
    }) => {
      await openHost(page)
      await showPr(page)
      await run(page, (host) => host.held.push("githubCommentLines"), undefined)
      await write(page, 2, "nit: rename", "Comment on PR #7", "a.ts")
      await box(page).press("ControlOrMeta+Enter")
      await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
      await write(page, index, "nit: rename", "Comment on PR #7", path)
      await expect(box(page)).toBeEnabled()
      if (late) {
        await show(page, pr, patch(2), "a.ts")
        const [{ line, side }] = await inputs(page, "githubCommentLines")
        await run(
          page,
          (host, spot) => host.deliver({ kind: "lateComment", text: "nit: rename", path: "a.ts", ...spot }),
          {
            line,
            side,
          },
        )
      } else
        await run(
          page,
          (host) =>
            host.reply(
              host.requests.find((r) => r.method === "githubCommentLines")!,
              { ok: true, output: "" },
            ),
          undefined,
        )
      await expect(box(page)).toHaveCount(1)
      await expect(file(page, path).locator(".wcp-inline-input")).toHaveValue("nit: rename")
      await expect(selected(page)).toHaveAttribute("data-idx", String(index))
      await box(page).press("Escape")
      await expect(box(page)).toHaveCount(0)
    })

test("a comment waiting behind one that another account refused isn't sent, and both keep their text", async ({
  page,
}) => {
  await openHost(page)
  await showPr(page)
  await run(page, (host) => host.held.push("githubCommentLines"), undefined)
  await write(page, 2, "first", "Comment on PR #7", "a.ts")
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(1)
  await write(page, 5, "second", "Comment on PR #7", "a.ts")
  await box(page).press("ControlOrMeta+Enter")
  await run(
    page,
    (host) =>
      host.reply(
        host.requests.find((r) => r.method === "githubCommentLines")!,
        { ok: false, output: "The comment wasn't sent. GitHub is signed in as other now.", account: true },
      ),
    undefined,
  )
  await expect(box(page)).toHaveValue("second")
  await expect(box(page)).toBeEnabled()
  // Long enough for the waiting one to have gone out.
  await page.waitForTimeout(100)
  expect(await inputs(page, "githubCommentLines")).toHaveLength(1)
  // Sent again, it goes out.
  await box(page).press("ControlOrMeta+Enter")
  await expect.poll(() => inputs(page, "githubCommentLines")).toHaveLength(2)
  expect((await inputs(page, "githubCommentLines"))[1]).toMatchObject({ body: "second" })
})
