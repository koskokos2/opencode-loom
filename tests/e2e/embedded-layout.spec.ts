import { expect, test, type Page } from "@playwright/test"

// Exercise the packaged Chromium page. The Solid test host supplies its own
// button styles and would mask missing dimensions in the Desktop embed.
async function openViewer(page: Page, fileCount = 1, bulk = false) {
  const script: string = require("../../gui/generated/changes-page.js")
  await page.addScriptTag({ content: script })
  await page.evaluate(
    ({ count, holdWrites }) => {
      const sessionId = "test"
      const send = (packet: object) =>
        window.dispatchEvent(new CustomEvent("opencode:message", { detail: { v: 1, scope: 1, ...packet } }))
      let seq = 0
      function deliver(value: object) {
        const text = JSON.stringify(value)
        const limit = 128 * 1024
        seq++
        for (let i = 0; i < text.length; i += limit)
          send({ kind: "part", seq, part: i / limit, last: i + limit >= text.length, text: text.slice(i, i + limit) })
      }
      const file = {
        path: "src/components/very-long-file-name-for-layout-testing.ts",
        unstaged: "M",
        stagedAdded: 0,
        stagedDeleted: 0,
        unstagedAdded: 1,
        unstagedDeleted: 1,
        binary: false,
      }
      const files = Array.from({ length: count }, (_, i) => ({
        ...file,
        path: holdWrites ? `docs/item-${i}.txt` : `${i}-${file.path}`,
      }))
      const replies: Record<string, unknown> = {
        gitChanges: {
          branch: "feature/test-a-long-branch-name-for-layout",
          total: files.length,
          files,
          truncated: false,
        },
        gitFileDiff: { patch: "@@ -1 +1 @@\n-before\n+after\n", binary: false, tooLarge: false },
        gitCommits: {
          base: "main",
          from: "a".repeat(40),
          head: "b".repeat(40),
          commits: Array.from({ length: 20 }, (_, i) => ({
            sha: String(i).padStart(40, "0"),
            subject: `Change ${i} with a long description that should truncate`,
            added: 1,
            deleted: 1,
          })),
        },
        lastTurn: [],
      }
      // Hold both halves of the round trip so a fast machine still exercises
      // the interval after the write succeeds and before the new list arrives.
      let staged = false
      let waiting = false
      const respond = (id: number, value: unknown) => deliver({ kind: "result", sessionId, id, value })
      const stats = document.body.dataset
      Object.assign(window, {
        opencode: {
          postMessage(frame: { kind: string; seq: number; text: string }) {
            if (frame.kind !== "part") return
            queueMicrotask(() => {
              send({ kind: "ack", seq: frame.seq, part: 0 })
              const request = JSON.parse(frame.text)
              if (request.kind !== "read") return
              if (request.method === "gitApplyPatch") {
                stats.target = request.input.target
                window.addEventListener("release-patch", () => respond(request.id, { ok: true, output: "" }), {
                  once: true,
                })
                return
              }
              if (holdWrites && ["gitStage", "gitUnstage"].includes(request.method)) {
                stats.writes = String(Number(stats.writes || 0) + 1)
                stats.paths = String(request.input.paths.length)
                deliver({ kind: "changed" })
                window.addEventListener(
                  "release-write",
                  (event) => {
                    const failed = event instanceof CustomEvent && event.detail === "fail"
                    if (!failed) staged = request.method === "gitStage"
                    waiting = true
                    respond(request.id, { ok: !failed, output: failed ? "Index locked" : "" })
                  },
                  { once: true },
                )
                return
              }
              if (holdWrites && request.method === "gitChanges") {
                stats.reads = String(Number(stats.reads || 0) + 1)
                if (waiting) {
                  waiting = false
                  window.addEventListener(
                    "release-list",
                    () => {
                      respond(request.id, {
                        branch: "main",
                        total: count,
                        truncated: false,
                        files: staged
                          ? files.map(({ path }) => ({
                              path,
                              staged: "A",
                              stagedAdded: 1,
                              stagedDeleted: 0,
                              unstagedAdded: 0,
                              unstagedDeleted: 0,
                              binary: false,
                            }))
                          : files,
                      })
                    },
                    { once: true },
                  )
                  return
                }
              }
              respond(request.id, replies[request.method])
            })
          },
        },
      })
      send({ kind: "bind", sessionId, directory: "example", tab: "changes" })
      deliver({
        kind: "render",
        initial: {
          view: holdWrites ? { mode: "all" } : undefined,
          theme: { dark: false, sans: "Arial", mono: "monospace", colors: {} },
          platform: "darwin",
          spots: [],
          prefs: {
            layout: "unified",
            wrap: false,
            ignoreWhitespace: false,
            lines: 3,
            files: true,
            width: 260,
            list: true,
            dock: true,
            image: "side",
          },
        },
      })
    },
    { count: fileCount, holdWrites: bulk },
  )
  await expect(page.locator(".wcp-explain-main").first()).toBeVisible()
}

test("Bulk staging and unstaging keep the viewer live until the refreshed list arrives", async ({ page }) => {
  await openViewer(page, 1075, true)
  const box = page.locator(".wcp-all input")
  const status = page.locator(".wcp-index-progress:visible")
  const body = page.locator("body")
  const header = page.locator(".wcp-file-head").first()
  await expect(header).toBeVisible()
  for (const [i, verb] of ["Staging", "Unstaging"].entries()) {
    const rect = await header.boundingBox()
    await header.evaluate((el) => {
      const top = el.getBoundingClientRect().top
      const checkFrame = () => {
        if (!el.isConnected || el.getBoundingClientRect().top !== top || document.querySelector(".wcp-loading")) {
          document.body.dataset.flicker = "true"
        }
        frame = requestAnimationFrame(checkFrame)
      }
      let frame = requestAnimationFrame(checkFrame)
      window.addEventListener("stop-sampling", () => cancelAnimationFrame(frame), { once: true })
    })
    if (i === 0) await page.locator(".wcp-commit-link:visible").click()
    else await box.click()
    await expect(status).toContainText(new RegExp(`${verb} 1,?075 files`))
    await expect(status.locator(".wts-spinner")).toHaveCSS("animation-name", "wts-spin")
    const spinner = status.locator(".wts-spinner")
    const angle = await spinner.evaluate((el) => getComputedStyle(el).transform)
    await expect(spinner).not.toHaveCSS("transform", angle)
    await expect(status).toBeInViewport({ ratio: 1 })
    await expect(body).toHaveAttribute("data-paths", "1075")
    await box.click()
    await expect(body).toHaveAttribute("data-writes", String(i + 1))
    await expect(body).toHaveAttribute("data-reads", String(i + 1))
    await page.locator(".wcp-commit-input:visible").fill("Keep this draft")
    await page.evaluate(() => window.dispatchEvent(new Event("release-write")))
    await expect(body).toHaveAttribute("data-reads", String(i + 2))
    await expect(status).toBeVisible()
    expect(await header.boundingBox()).toEqual(rect)
    await page.evaluate(() => window.dispatchEvent(new Event("release-list")))
    await expect(status).toHaveCount(0)
    await expect(box).toBeChecked({ checked: i === 0 })
    await expect(page.locator(".wcp-commit-input:visible")).toHaveValue("Keep this draft")
    await expect(page.locator(".wcp-loading")).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event("stop-sampling")))
    await expect(body).not.toHaveAttribute("data-flicker", "true")
  }
})

for (const label of ["Stage hunk", "Stage selected lines"]) {
  test(`${label} shows progress during a slow patch`, async ({ page }) => {
    await openViewer(page)
    if (label === "Stage hunk") await page.locator("[data-hunk]").first().hover()
    else await page.locator(".wcp-num").first().click()
    const button = page.getByRole("button", { name: label, exact: true }).first()
    await button.click()
    await expect(page.locator("body")).toHaveAttribute("data-target", "stage")
    await expect(page.locator(".wcp-index-progress:visible")).toHaveText("Staging selection…")
    await expect(button).toBeDisabled()
    await page.evaluate(() => window.dispatchEvent(new Event("release-patch")))
    await expect(page.locator(".wcp-index-progress")).toHaveCount(0)
    await expect(page.locator(".loom-feedback")).toContainText("Staged")
  })
}

test("A failed bulk write clears progress after refresh and waits for a manual retry", async ({ page }) => {
  await openViewer(page, 300, true)
  const progress = page.locator(".wcp-index-progress:visible")
  const box = page.locator(".wcp-all input")
  const tree = page.locator(".wcp-tree:visible")
  await tree.evaluate((el) => (el.style.width = "200px"))
  await page.locator(".wcp-commit-toggle:visible").click()
  await box.click()
  await expect(progress).toContainText("Staging 300 files")
  expect(
    await progress.evaluate(
      (el) => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right,
    ),
  ).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("release-write", { detail: "fail" })))
  await expect(page.locator(".loom-feedback")).toContainText("Index locked")
  await expect(page.locator("body")).toHaveAttribute("data-reads", "2")
  await page.evaluate(() => window.dispatchEvent(new Event("release-list")))
  await expect(progress).toHaveCount(0)
  await expect(box).not.toBeChecked()
  await expect(page.locator("body")).toHaveAttribute("data-writes", "1")
  await box.click()
  await expect(page.locator("body")).toHaveAttribute("data-writes", "2")
  await page.evaluate(() => window.dispatchEvent(new Event("release-write")))
  await expect(page.locator("body")).toHaveAttribute("data-reads", "3")
  await page.evaluate(() => window.dispatchEvent(new Event("release-list")))
  await expect(box).toBeChecked()
  await expect(progress).toHaveCount(0)
})

test("The Explain menu opens above a file near the lower edge", async ({ page }) => {
  await page.setViewportSize({ width: 435, height: 526 })
  await openViewer(page, 8)
  await expect(page.locator(".wcp-lines").first()).toBeVisible()
  const arrows = page.locator(".wcp-explain-caret")
  const index = await arrows.evaluateAll((items) =>
    items.findIndex((el) => {
      const { bottom } = el.getBoundingClientRect()
      return bottom > innerHeight - 60 && bottom < innerHeight
    }),
  )
  expect(index).toBeGreaterThan(0)
  await arrows.nth(index).click()
  await expect(page.locator(".wcp-explain-menu")).toBeInViewport({ ratio: 1 })
  const bottom = await page.locator(".wcp-explain-menu").evaluate((el) => el.getBoundingClientRect().bottom)
  const dockTop = await page.locator(".wcp-commit-dock").evaluate((el) => el.getBoundingClientRect().top)
  expect(bottom).toBeLessThanOrEqual(dockTop - 4)
  await page.locator(".wcp-explain-menu").getByText("Attach").click()
  await expect(page.locator(".wcp-explain-menu")).toHaveCount(0)
})

test("Desktop Changes preserves control sizes and insets as the toolbar folds", async ({ page }) => {
  await openViewer(page)
  const explain = page.locator(".wcp-explain-main")
  await expect(explain).toHaveCSS("height", "24px")
  await expect(explain).toHaveCSS("padding-left", "9px")
  await expect(explain).toHaveCSS("padding-right", "9px")
  await expect(page.locator(".wcp-explain-caret")).toHaveCSS("width", "18px")
  await expect(page.locator(".wcp-explain-caret svg")).toHaveCSS("width", "14px")
  await expect(page.locator(".wcp-search input")).toHaveCSS("height", "28px")
  await expect(page.locator(".wcp-filter-trigger button")).toHaveCSS("width", "20px")
  await expect(page.locator(".wcp-branch")).toHaveCSS("padding-left", "9px")
  await expect(page.locator(".wcp-file-head")).toHaveCSS("height", "34px")
  await expect(page.locator(".wcp-bar")).toHaveCSS("height", "38px")
  await expect(page.locator(".wcp-copy-path")).toHaveCSS("opacity", "0.45")
  await page.locator(".wcp-file-head").hover()
  await expect(page.locator(".wcp-copy-path")).toHaveCSS("opacity", "1")
  await page.locator(".wcp-filter-trigger button").click()
  await expect(page.locator(".wcp-filter-menu")).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  for (const width of [1200, 800, 640, 486, 380, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const issues = []
            for (const el of document.querySelectorAll<HTMLElement>(
              ".wcp-file-head, .wcp-bar, .wcp-search, .wcp-commit-actions, .wcp-commit-head",
            )) {
              if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) issues.push(el.className)
            }
            return issues
          }),
        { message: `Controls overflow at ${width}px` },
      )
      .toEqual([])
    await expect(page.locator(".wcp-explain-wrap")).toHaveCSS("height", "24px")
    const suffix = page.locator(".wcp-branch-end")
    if (await suffix.isVisible()) {
      expect(
        await suffix.evaluate((el) => {
          const text = document.createRange()
          text.selectNodeContents(el)
          return text.getBoundingClientRect().width - el.getBoundingClientRect().width
        }),
      ).toBeLessThanOrEqual(0.01)
    }
  }
  await page.locator(".wcp-explain-caret").click()
  await expect(page.locator(".wcp-explain-menu")).toBeInViewport({ ratio: 1 })
})

test("Folded toolbar menus stay inside a short panel and keep their row heights", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 350 })
  await openViewer(page)
  for (const [toggle, menu, row] of [
    [".wcp-mode-button", ".wcp-mode-menu", ".wcp-mode-option"],
    [".wcp-more button", ".wcp-more-menu", ".wcp-more-row"],
  ]) {
    await page.locator(toggle).first().click()
    await expect(page.locator(menu)).toBeInViewport({ ratio: 1, timeout: 1500 })
    await expect(page.locator(row).first()).toHaveCSS("height", "28px")
    await page.locator(row).last().scrollIntoViewIfNeeded()
    await expect(page.locator(row).last()).toBeInViewport({ ratio: 1 })
    if (toggle === ".wcp-mode-button") {
      await page.locator(".wcp-commits-item > button").click()
      const last = page.locator(".wcp-submenu button").last()
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeInViewport({ ratio: 1 })
      await expect(page.locator(".wcp-mode > .wcp-mode-menu")).toBeInViewport({ ratio: 1 })
    }
    await page.keyboard.press("Escape")
  }
})

test("Changes keeps line and comment actions inside a narrow diff", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 })
  await openViewer(page)
  await page.locator(".wcp-num").first().click()
  const pill = page.locator(".wcp-sel-pill")
  await expect(pill).toBeVisible()
  await expect(pill).toBeInViewport({ ratio: 1 })
  await pill.getByText("Ask agent").click()
  await expect(page.locator(".wcp-inline-input")).toBeInViewport({ ratio: 1 })
  const send = page.locator(".wcp-inline-actions button").last()
  await expect(send).toBeInViewport({ ratio: 1 })
  await expect(send).toBeDisabled()
  const before = await send.boundingBox()
  await page.locator(".wcp-inline-input").fill("Check this line")
  await expect(send).toBeEnabled()
  expect(await send.boundingBox()).toEqual(before)
})
