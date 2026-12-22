import { createRequire } from "node:module"
import { expect, test, type Page } from "@playwright/test"

const script: string = createRequire(import.meta.url)("../../gui/generated/changes-page.js")
const FILES = 12

/** The packaged page on a PR, over a host that reads the commits the page last accepted. */
async function openPr(page: Page, { clone = true, viewed = false } = {}) {
  await page.setViewportSize({ width: 486, height: 735 })
  await page.addScriptTag({ content: script })
  await page.evaluate(
    ({ count, clone: local, viewed: marked }) => {
      const sessionId = "test"
      const send = (packet: object) =>
        window.dispatchEvent(new CustomEvent("opencode:message", { detail: { v: 1, scope: 1, ...packet } }))
      let seq = 0
      const deliver = (value: object) =>
        send({ kind: "part", seq: ++seq, part: 0, last: true, text: JSON.stringify(value) })
      const shas = { old: "a".repeat(40), new: "b".repeat(40) }
      const state = (head: string, directory: string | undefined = "/repo") => ({
        branch: "feature",
        headSha: head,
        review: { id: "PR", headSha: head },
        comparison: directory ? { directory, headSha: head, base: "main", baseSha: "0".repeat(40) } : undefined,
      })
      let accepted = shas.old
      const log: string[] = []
      const reads: string[] = []
      const files = (head: string) => [
        ...Array.from({ length: count }, (_, i) => ({ path: `src/file-${String(i).padStart(2, "0")}.ts` })),
        ...(head === shas.new ? [{ path: "src/pushed.ts" }] : []),
      ]
      const answer = (method: string, input: Record<string, string>) => {
        if (method === "gitCommits") reads.push(method)
        if (method === "gitCommits") {
          if (input.head !== accepted) return
          return {
            base: "main",
            baseSha: "0".repeat(40),
            from: "f".repeat(40),
            head: input.head,
            commits: [{ sha: input.head, subject: "Change", added: 1, deleted: 0 }],
            added: 1,
            deleted: 0,
          }
        }
        if (method === "gitRangeFiles")
          return {
            files: files(input.to).map((file) => ({
              ...file,
              staged: "M",
              stagedAdded: 1,
              stagedDeleted: 1,
              unstagedAdded: 0,
              unstagedDeleted: 0,
              binary: false,
            })),
            total: files(input.to).length,
          }
        if (method === "gitFileDiff") {
          const changed = input.path.endsWith("file-06.ts") && input.to === shas.new ? "again" : "after"
          return { patch: `@@ -1 +1 @@\n-before\n+${changed}\n`, binary: false, tooLarge: false }
        }
        if (method === "githubViewedFiles")
          return {
            ok: true,
            files: marked ? { "src/file-00.ts": accepted === shas.new ? "DISMISSED" : "VIEWED" } : {},
          }
        if (method === "githubPrFiles")
          return {
            ok: true,
            headSha: accepted,
            truncated: false,
            files: [{ path: "src/remote.ts", status: "M", added: 1, deleted: 1, patch: "@@ -1 +1 @@\n-a\n+b\n" }],
          }
      }
      Object.assign(window, {
        log,
        reads,
        host: {
          push: (id: number, directory?: string | null) =>
            deliver({ kind: "prUpdate", id, pr: state(shas.new, directory === null ? "" : directory) }),
          fail: () => deliver({ kind: "prFailed" }),
          reveal: (path: string) =>
            deliver({
              kind: "reveal",
              spot: {
                view: "pr:example/demo#17",
                path,
                offset: 0,
                top: 0,
                line: { kind: "add", new: 1, hash: 2 ** 32 },
                lineOffset: -60,
              },
            }),
          behind: (commits: number) => deliver({ kind: "prBehind", behind: commits }),
        },
        opencode: {
          postMessage(frame: { kind: string; seq: number; text: string }) {
            if (frame.kind !== "part") return
            queueMicrotask(() => {
              send({ kind: "ack", seq: frame.seq, part: 0 })
              const request = JSON.parse(frame.text)
              if (request.kind === "prShown") accepted = shas.new
              if (request.kind === "toast") log.push(`toast ${request.title}`)
              if (request.kind === "prShown" || request.kind === "refreshPr") log.push(request.kind)
              if (request.kind !== "read") return
              const value = answer(request.method, request.input)
              deliver({ kind: "result", sessionId, id: request.id, ...(value ? { value } : { error: "Wrong read" }) })
            })
          },
        },
      })
      send({ kind: "bind", sessionId, directory: "/session", tab: "changes/example/demo/17" })
      deliver({
        kind: "render",
        initial: {
          ...state(shas.old, local ? "/repo" : ""),
          theme: { dark: false, sans: "Arial", mono: "monospace", colors: {} },
          platform: "darwin",
          spots: [],
          prefs: {
            layout: "unified",
            wrap: false,
            ignoreWhitespace: false,
            lines: 3,
            files: false,
            width: 260,
            image: "side",
          },
        },
      })
    },
    { count: FILES, clone, viewed },
  )
  await expect(page.locator(".wcp-lines").first()).toContainText(clone ? "after" : "b")
}
type Host = {
  push: (id: number, directory?: string | null) => void
  fail: () => void
  behind: (n: number) => void
  reveal: (path: string) => void
}
const host = (page: Page, run: (host: Host) => void) => page.evaluate<void>(`(${run.toString()})(window.host)`)
const log = (page: Page) => page.evaluate(() => (window as unknown as { log: string[] }).log)
const update = (page: Page) => page.locator(".wcp-preview-update")
const lineNumber = (page: Page) => page.locator(".wcp-lines").first().locator(".wcp-num").last()
const fileCount = (page: Page) => page.locator(".wcp-files-control button").first()

test("new commits update the open diff in place and keep the reading position", async ({ page }) => {
  await openPr(page)
  const scroller = page.locator(".wcp-diff").first()
  await scroller.evaluate((element) => {
    element.dispatchEvent(new WheelEvent("wheel", { deltaY: 300, bubbles: true }))
    element.scrollTop = 420
  })
  await page.waitForTimeout(300)
  // The scroll offset itself can change as heights above settle, so compare what's on screen.
  const reading = () =>
    scroller.evaluate((element) => {
      const edge = element.getBoundingClientRect().top
      const names = [...element.querySelectorAll(".wcp-path-name")]
      const lines = [...element.querySelectorAll(".wcp-lines")]
      const line = lines.find((item) => item.getBoundingClientRect().top > edge)
      // The file's own header is the last one before its lines.
      const name = names
        .reverse()
        .find((item) => line && item.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)
      return { file: name?.textContent, top: Math.round((line?.getBoundingClientRect().top ?? 0) - edge) }
    })
  const before = await reading()
  expect(before.file).toBeTruthy()
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(300)
  await page.evaluate(() => {
    const seen = window as unknown as { blank: boolean }
    seen.blank = false
    const check = () => {
      if (!document.querySelector(".wcp-lines")) seen.blank = true
      requestAnimationFrame(check)
    }
    check()
  })
  await host(page, (h) => h.push(1))
  await expect(fileCount(page)).toContainText(String(FILES + 1))
  await expect.poll(() => log(page)).toEqual(["prShown", "toast #17 has new commits. Its changes now show them."])
  await expect(update(page)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { blank: boolean }).blank)).toBe(false)
  await expect(page.getByText("again")).toBeVisible()
  // Measuring sections again can move the anchored line by a few pixels, well under one row.
  const after = await reading()
  expect(after.file).toBe(before.file)
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(4)
  await expect(page.getByText("Wrong read")).toHaveCount(0)
})

test("a selection holds the update until it's cleared", async ({ page }) => {
  await openPr(page)
  await lineNumber(page).click()
  await host(page, (h) => h.push(1))
  await expect(update(page)).toHaveText("New commits")
  expect(await log(page)).toEqual([])
  await expect(fileCount(page)).toContainText(String(FILES))
  // The button fits beside the chip without pushing the toolbar out of the panel.
  const bar = page.locator(".wcp-bar")
  expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await lineNumber(page).click()
  await expect(update(page)).toHaveCount(0)
  await expect(fileCount(page)).toContainText(String(FILES + 1))
})

test("an unsent question keeps its text while new commits wait", async ({ page }) => {
  await openPr(page)
  await lineNumber(page).click()
  await page.locator(".wcp-sel-btn").first().click()
  const input = page.locator(".wcp-inline-input")
  await input.fill("Why before?")
  await host(page, (h) => h.push(1))
  await expect(update(page)).toBeVisible()
  await expect(page.locator("[data-tip*='discard it']")).toHaveCount(1)
  await expect(input).toHaveValue("Why before?")
  await expect(input).toBeFocused()
})

test("New commits shows them straight away and drops the selection", async ({ page }) => {
  await openPr(page)
  await lineNumber(page).click()
  await host(page, (h) => h.push(1))
  await update(page).click()
  await expect(fileCount(page)).toContainText(String(FILES + 1))
  await expect(update(page)).toHaveCount(0)
  await expect(page.locator(".wcp-sel-btn")).toHaveCount(0)
})

test("commits that can't be loaded leave the diff alone and offer a retry", async ({ page }) => {
  await openPr(page)
  await host(page, (h) => h.fail())
  await expect(update(page)).toHaveAttribute("data-state", "failed")
  await expect(page.locator(".wcp-lines").first()).toContainText("after")
  await update(page).click()
  await expect.poll(() => log(page)).toEqual(["refreshPr"])
  await host(page, (h) => h.push(1))
  await expect(update(page)).toHaveCount(0)
  await expect(fileCount(page)).toContainText(String(FILES + 1))
})

test("the chip counts the commits the local branch lacks, and GitHub's diff takes over without a clone", async ({
  page,
}) => {
  await openPr(page)
  const behind = page.locator(".wcp-preview-behind")
  await expect(behind).toHaveCount(0)
  await host(page, (h) => h.behind(3))
  await expect(behind).toHaveText("↓3")
  await expect(page.locator("[data-tip*='3 commits behind this PR']")).toHaveCount(1)
  await host(page, (h) => h.behind(0))
  await expect(behind).toHaveCount(0)
  await host(page, (h) => h.push(1, null))
  await expect(page.locator(".wcp-preview-remote")).toBeVisible()
  await expect(page.locator(".wcp-lines").first()).toContainText("b")
})

test("a file you had viewed opens again when a push changes it", async ({ page }) => {
  await openPr(page, { viewed: true })
  await expect(page.locator(".wcp-lines")).not.toHaveCount(0)
  const first = page.locator(".wcp-path-name").first()
  await expect(first).toHaveText("file-00.ts")
  const gap = () =>
    page.evaluate(() => {
      const [one, two] = [...document.querySelectorAll(".wcp-path-name")].map(
        (item) => item.getBoundingClientRect().top,
      )
      return two - one
    })
  await expect.poll(gap).toBeLessThan(50)
  await expect(page.locator(".wcp-check, .wcp-viewed").first()).toBeVisible()
  await page.evaluate(() => {
    const seen = window as unknown as { emptied: boolean }
    seen.emptied = false
    new MutationObserver(() => {
      if (!document.querySelector(".wcp-check, .wcp-viewed")) seen.emptied = true
    }).observe(document.body, { childList: true, subtree: true })
  })
  await host(page, (h) => h.push(1))
  await expect.poll(gap).toBeGreaterThan(60)
  // The commit list stays up while the new one loads, so the panel isn't set up again as for another folder.
  expect(await page.evaluate(() => (window as unknown as { emptied: boolean }).emptied)).toBe(false)
})

test("moving from GitHub's diff to a clone isn't announced as a new base", async ({ page }) => {
  await openPr(page, { clone: false })
  await expect(page.locator(".wcp-preview-remote")).toBeVisible()
  await lineNumber(page).click()
  await host(page, (h) => h.push(1))
  await expect(update(page)).toHaveText("New commits")
  await lineNumber(page).click()
  await expect(page.locator(".wcp-preview-remote")).toHaveCount(0)
  await expect(fileCount(page)).toContainText(String(FILES + 1))
})

test("a tooltip follows its button's text and goes when the button does", async ({ page }) => {
  await openPr(page)
  await lineNumber(page).click()
  await host(page, (h) => h.push(1))
  const tip = page.getByRole("tooltip")
  await update(page).hover()
  await expect(tip).toBeVisible()
  const before = await tip.textContent()
  await host(page, (h) => h.fail())
  await expect(tip).not.toHaveText(before ?? "")
  await page.evaluate(() => document.querySelector(".wcp-preview-update")?.closest("[data-tip]")?.remove())
  await expect(tip).toHaveCount(0)
})

test("a review thread opens its file in the diff already on screen", async ({ page }) => {
  await openPr(page, { viewed: true })
  const top = (name: string) =>
    page.evaluate((file) => {
      const names = [...document.querySelectorAll(".wcp-path-name")]
      const edge = document.querySelector(".wcp-diff")?.getBoundingClientRect().top ?? 0
      const item = names.find((each) => each.textContent === file)
      return item ? Math.round(item.getBoundingClientRect().top - edge) : undefined
    }, name)
  // A viewed file starts collapsed; the thread's line has to be visible.
  const lines = page.locator(".wcp-lines")
  const before = await lines.count()
  await host(page, (h) => h.reveal("src/file-00.ts"))
  await expect.poll(() => lines.count()).toBeGreaterThan(before)
  await host(page, (h) => h.reveal("src/file-03.ts"))
  await expect.poll(() => top("file-03.ts")).toBeLessThan(80)
  expect(await top("file-03.ts")).toBeGreaterThanOrEqual(0)
  expect(await page.evaluate(() => (window as unknown as { reads: string[] }).reads.length)).toBe(1)
  await host(page, (h) => h.reveal("src/removed.ts"))
  await expect.poll(() => log(page)).toEqual(["toast removed.ts isn’t in this diff any more."])
})

test("a diff read from GitHub carries a muted GitHub icon in the PR chip, at every width", async ({ page }) => {
  await openPr(page, { clone: false })
  const icon = page.locator(".wcp-preview-chip").getByRole("img", { name: "GitHub" })
  for (const width of [900, 420, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await expect(icon.locator("svg path")).toHaveCount(1)
    // The toolbar refolds a moment after the panel changes width.
    await expect(async () => {
      const [chip, mark] = [await page.locator(".wcp-preview-chip").boundingBox(), await icon.boundingBox()]
      expect(mark!.width).toBeGreaterThan(10)
      expect(mark!.x + mark!.width).toBeLessThanOrEqual(chip!.x + chip!.width)
    }).toPass({ timeout: 3000 })
  }
})
