import { createRequire } from "node:module"
import { expect, test, type Page } from "@playwright/test"

const script: string = createRequire(import.meta.url)("../../gui/generated/changes-page.js")

// Exercise the packaged Chromium page. The Solid test host supplies its own
// button styles and would mask missing dimensions in the Desktop embed.
async function openViewer(page: Page, fileCount = 1, bulk = false, sample: "normal" | "rename" | "test" = "normal") {
  await page.addScriptTag({ content: script })
  await page.evaluate(
    ({ count, holdWrites, sample: fixture }) => {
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
        path: fixture === "test" ? "src/example.test.ts" : "src/components/very-long-file-name-for-layout-testing.ts",
        unstaged: "M",
        stagedAdded: 0,
        stagedDeleted: 0,
        unstagedAdded: 1,
        unstagedDeleted: 1,
        binary: false,
        ...(fixture === "rename"
          ? {
              path: "src/components/renamed-illustration.svg",
              oldPath: "src/components/a-very-long-former-illustration-name.svg",
              unstagedAdded: 123456,
              unstagedDeleted: 234567,
            }
          : {}),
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
        gitDraftCommit: { ok: true, message: "Editable draft" },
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
      window.addEventListener("change-editor", (event) => {
        if (event instanceof CustomEvent) deliver({ kind: "editor", editor: event.detail })
      })
      Object.assign(window, {
        opencode: {
          postMessage(frame: { kind: string; seq: number; text: string }) {
            if (frame.kind !== "part") return
            queueMicrotask(() => {
              send({ kind: "ack", seq: frame.seq, part: 0 })
              const request = JSON.parse(frame.text)
              if (request.kind === "openIn") stats.opened = JSON.stringify(request)
              if (request.kind === "toast") stats.toast = [request.title, request.description].join(" ")
              if (request.kind === "failureReport") stats.failure = request.headline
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
          editor: { label: "Open in editor", icon: "editor", files: true },
          view: holdWrites ? { mode: "all" } : undefined,
          // Linux has metric-compatible copies of these two, so widths match across systems.
          theme: { dark: false, sans: "Arial", mono: "Courier New", colors: {} },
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
    { count: fileCount, holdWrites: bulk, sample },
  )
  await expect(page.locator(".wcp-explain-main").first()).toBeVisible()
}

// A flex item can shrink while its child paints over the next one. Measure
// the actual controls and text, not only the parent's scroll width.
test("Commit controls keep their insets, visible labels and neutral colors across themes and widths", async ({
  page,
}) => {
  await openViewer(page)
  await expect(page.locator(".wcp-commit-status:visible")).toHaveText("0 staged")
  const stage = page.locator(".wcp-commit-link:visible")
  const draft = page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible")
  for (const dark of [false, true]) {
    await page.evaluate((isDark) => {
      const style = document.documentElement.style
      style.colorScheme = isDark ? "dark" : "light"
      style.setProperty("--font-family-sans", "Arial")
      style.setProperty("--v2-text-action-primary-base", "#16bfb4")
      style.setProperty("--v2-text-text-base", isDark ? "#eeeeee" : "#171717")
      style.setProperty("--v2-text-text-muted", isDark ? "#bbbbbb" : "#555555")
    }, dark)
    for (const button of [stage, draft]) {
      await expect(button).toHaveCSS("height", "22px")
      await expect(button).toHaveCSS("padding", "0px 7px")
      await expect(button).toHaveCSS("border-width", "1px")
      await expect(button).toHaveCSS("color", dark ? "rgb(187, 187, 187)" : "rgb(85, 85, 85)")
    }
    const before = await stage.boundingBox()
    await stage.hover()
    await expect(stage).toHaveCSS("color", dark ? "rgb(238, 238, 238)" : "rgb(23, 23, 23)")
    expect(await stage.boundingBox()).toEqual(before)
    await page.mouse.move(0, 0)
  }
  const check = async (width: number) => {
    const box = page.locator(".wcp-commit:visible")
    const issues = await box.evaluate((el) => {
      const bounds = el.getBoundingClientRect()
      const problems: string[] = []
      const elements = el.querySelectorAll<HTMLElement>("button:not([hidden]), .wcp-commit-status, textarea")
      const rects: DOMRect[] = []
      for (const control of elements) {
        const rect = control.getBoundingClientRect()
        if (!rect.width) continue
        if (
          rect.left < bounds.left + 5 ||
          rect.right > bounds.right - 9 ||
          rects.some(
            (other) =>
              Math.min(other.right, rect.right) - Math.max(other.left, rect.left) > 0 &&
              Math.min(other.bottom, rect.bottom) - Math.max(other.top, rect.top) > 0,
          )
        )
          problems.push(control.className)
        rects.push(rect)
        const label = control.querySelector(".wcp-commit-label") ?? control
        if (label.scrollWidth > label.clientWidth + 1) problems.push(label.textContent)
      }
      return problems
    })
    expect(issues, `Commit box at ${width}px`).toEqual([])
    await expect(stage).toBeInViewport({ ratio: 1 })
    await expect(draft).toBeInViewport({ ratio: 1 })
  }
  for (const width of [240, 260, 320, 355, 356, 360, 480, 560]) {
    await page.locator(".wcp-tree").evaluate((el, w) => (el.style.width = `${w}px`), width)
    await check(width)
  }
  for (const width of [486, 380, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await page.locator(".wcp-commit-dock").waitFor()
    await check(width)
  }
})

test("file lists fade only toward hidden rows, including after filtering", async ({ page }) => {
  await openViewer(page, 60, true)
  async function check(selector: string) {
    const list = page.locator(selector)
    await expect(list).toHaveCSS("mask-image", /18px/)
    await expect(list).not.toHaveCSS("mask-image", /14px/)
    await list.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2))
    await expect(list).toHaveCSS("mask-image", /14px.*18px/)
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await expect(list).toHaveCSS("mask-image", /14px/)
    await expect(list).not.toHaveCSS("mask-image", /18px/)
  }
  await check(".wcp-list")
  await page.locator(".wcp-files-toggle").click()
  await page.locator(".wcp-files-button").click()
  await check(".wcp-files-list")
  await page.locator(".wcp-files-search").fill("item-42")
  await expect(page.locator(".wcp-files-list")).toHaveCSS("mask-image", "none")
})

test("File-list controls fill the strip and Reset appears without moving filter rows", async ({ page }) => {
  await openViewer(page, 1, false, "test")
  const toggle = page.locator(".wcp-files-toggle")
  const counter = page.locator(".wcp-files-button")
  await expect(toggle).toHaveCSS("height", "24px")
  await expect(counter).toHaveCSS("height", "24px")
  await expect(counter).toHaveCSS("border-left-width", "1px")
  await page.locator(".wcp-filter-trigger button").click()
  const row = page.locator(".wcp-filter-row:enabled").first()
  const before = await row.boundingBox()
  await row.click()
  const reset = page.locator(".wcp-filter-reset")
  await expect(reset).toHaveCSS("height", "22px")
  await expect(reset).toHaveCSS("padding", "0px 7px")
  expect(await row.boundingBox()).toEqual(before)
  await reset.click()
  await page.keyboard.press("Escape")
  await toggle.click()
  await expect(counter).toHaveCSS("height", "24px")
  await counter.click()
  await expect(page.locator(".wcp-files-search")).toHaveCSS("padding", "0px 8px")
  await expect(page.locator(".wcp-files-menu")).toBeInViewport({ ratio: 1 })
})

test("Renamed SVGs with large counts leave room for file actions and Show diff", async ({ page }) => {
  await openViewer(page, 1, false, "rename")
  const heading = page.locator(".wcp-file-head")
  const show = page.getByRole("button", { name: "Show diff", exact: true })
  for (const width of [1200, 800, 560, 486, 420, 360, 320]) {
    await page.setViewportSize({ width, height: 600 })
    await expect(heading).toHaveCSS("height", "34px")
    await expect(page.locator(".wcp-explain-wrap")).toBeInViewport({ ratio: 1 })
    await expect(show).toHaveCSS("white-space", "nowrap")
    await expect(show).toBeInViewport({ ratio: 1 })
    await expect(page.locator(".wcp-path")).toHaveAttribute(
      "title",
      /former-illustration-name\.svg.*renamed-illustration\.svg\n\+123456 −234567/,
    )
    expect(await heading.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    // Outside macOS the scrollbar takes 10px of this.
    expect(await page.locator(".wcp-path").evaluate((el) => el.clientWidth)).toBeGreaterThan(24)
  }
})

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
    await expect(page.locator(".wcp-index-progress:visible")).toHaveText("Staging selection")
    await expect(button).toBeDisabled()
    await page.evaluate(() => window.dispatchEvent(new Event("release-patch")))
    await expect(page.locator(".wcp-index-progress")).toHaveCount(0)
    await expect(page.locator("body")).toHaveAttribute("data-toast", /Staged/)
  })
}

test("A failed bulk write clears progress after refresh and waits for a manual retry", async ({ page }) => {
  await openViewer(page, 300, true)
  const progress = page.locator(".wcp-index-progress:visible")
  const box = page.locator(".wcp-all input")
  const tree = page.locator(".wcp-tree:visible")
  await tree.evaluate((el) => (el.style.width = "200px"))
  await page.locator(".wcp-commit-toggle:visible").click()
  await expect(page.locator(".wcp-commit-collapsed:visible .wcp-commit-status")).toHaveText("0 staged")
  await box.click()
  await expect(progress).toContainText("Staging 300 files")
  expect(
    await progress.evaluate(
      (el) => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right,
    ),
  ).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("release-write", { detail: "fail" })))
  await expect(page.locator("body")).toHaveAttribute("data-failure", /Index locked/)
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

test("Draft focuses the visible message field across dock and file list transitions", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 760 })
  await openViewer(page)
  for (const width of [480, 1200, 480]) {
    await page.setViewportSize({ width, height: 760 })
    const box = page.locator(width === 480 ? ".wcp-commit-dock" : ".wcp-tree")
    const message = box.locator(".wcp-commit-input:visible")
    await expect(message).toBeVisible()
    await box.locator(".wcp-commit-draft:not(.wcp-commit-ship)").click()
    await expect(message).toHaveValue("Editable draft")
    await expect(message).toBeFocused()
    await page.keyboard.type(" edited")
    await expect(message).toHaveValue("Editable draft edited")
  }
})

test("Open the checkout from either toolbar width and the local file from its header", async ({ page }) => {
  await openViewer(page)
  const toolbar = page.locator(".wcp-bar")
  const action = toolbar.getByRole("button", { name: "Open in editor" })
  const file = page.locator(".wcp-open-file button")
  const tip = page.getByRole("tooltip")
  await toolbar.evaluate((bar) => {
    bar.style.setProperty("--v2-icon-icon-muted", "#505050")
    bar.style.setProperty("--v2-icon-icon-base", "#303030")
    bar.style.setProperty("--v2-overlay-simple-overlay-hover", "#eeeeee")
    bar.style.setProperty("--v2-overlay-simple-overlay-pressed", "#dddddd")
  })
  const split = toolbar.locator(".wcp-view-group .wcp-icon-toggle button")
  await split.click()
  await expect(action).toBeVisible()
  await expect(action.locator("svg path")).toHaveAttribute("d", /^M1\.5 8\.5/)
  await action.hover()
  await expect(split).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(split).toHaveCSS("color", "rgb(79, 148, 244)")
  await expect(action).toHaveCSS("color", "rgb(80, 80, 80)")
  await expect(action).toHaveCSS("background-color", "rgb(238, 238, 238)")
  await expect(tip).toHaveText("Open in editor")
  await expect(tip).toBeInViewport({ ratio: 1 })
  await page.mouse.down()
  await expect(action).toHaveCSS("color", "rgb(48, 48, 48)")
  await page.mouse.up()
  await expect(tip).toHaveCount(0)
  await expect(page.locator("body")).toHaveAttribute("data-opened", JSON.stringify({ kind: "openIn", file: null }))
  await file.click()
  await expect(page.locator("body")).toHaveAttribute(
    "data-opened",
    JSON.stringify({ kind: "openIn", file: "0-src/components/very-long-file-name-for-layout-testing.ts" }),
  )
  await expect(page.locator(".wcp-file-body")).toBeVisible()
  await page.setViewportSize({ width: 350, height: 500 })
  await expect(action).toHaveCount(0)
  await page.getByRole("button", { name: "More options" }).click()
  const folded = page.getByRole("menuitem", { name: "Open in editor" })
  await folded.click()
  await expect(folded).toHaveCount(0)
  await expect(page.locator("body")).toHaveAttribute("data-opened", JSON.stringify({ kind: "openIn", file: null }))
  await page.setViewportSize({ width: 1150, height: 650 })
  await expect(action).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("change-editor", {
        detail: { label: "Open in Terminal", icon: "terminal", files: false },
      }),
    ),
  )
  await expect(toolbar.getByRole("button", { name: "Open in Terminal" })).toBeVisible()
  await expect(file).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("change-editor", { detail: null })))
  await expect(toolbar.getByRole("button", { name: /^Open in/ })).toHaveCount(0)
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
  for (const width of [1200, 320, 800, 640, 486, 380, 320]) {
    await page.setViewportSize({ width, height: 700 })
    // setViewportSize can return before Chromium delivers ResizeObserver.
    // Check the first painted layout, including the first trip through compact mode.
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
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
    if (width === 380) expect(await suffix.isVisible()).toBe(true)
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

test("the viewer paints the theme and clears the previous view before Desktop reveals it", async ({ page }) => {
  await page.addScriptTag({ content: script })
  const shown = await page.evaluate(async () => {
    let frames = 0
    const count = () => {
      frames++
      requestAnimationFrame(count)
    }
    requestAnimationFrame(count)
    const bind = (scope: number, color: string) =>
      new Promise((resolve) => {
        const start = frames
        Object.assign(window, {
          opencode: {
            postMessage(frame: { kind: string; scope: number }) {
              if (frame.kind !== "ready" || frame.scope !== scope) return
              resolve({
                color: getComputedStyle(document.body).backgroundColor,
                scheme: document.documentElement.style.colorScheme,
                children: document.body.childElementCount,
                painted: frames > start,
              })
            },
          },
        })
        const theme = { dark: true, sans: "Inter", mono: "Menlo", colors: { "v2-background-bg-base": color } }
        window.dispatchEvent(
          new CustomEvent("opencode:message", {
            detail: { v: 1, kind: "bind", scope, sessionId: "test", tab: "changes", directory: "/repo", theme },
          }),
        )
      })
    const first = await bind(1, "#101010")
    document.body.append(document.createElement("main"))
    return [first, await bind(2, "#202020")]
  })
  expect(shown).toEqual([
    { color: "rgb(16, 16, 16)", scheme: "dark", children: 0, painted: true },
    { color: "rgb(32, 32, 32)", scheme: "dark", children: 0, painted: true },
  ])
})

test("A busy button puts its spinner where the icon was and shows it only after a moment", async ({ page }) => {
  await openViewer(page)
  const buttons = {
    draft: page.locator(".wcp-commit-draft:not(.wcp-commit-ship):visible"),
    ship: page.locator(".wcp-commit-ship:visible"),
  }
  for (const [name, button] of Object.entries(buttons)) {
    const look = () =>
      button.evaluate((el) => {
        const text = el.querySelector("span")
        const spinner = getComputedStyle(el, "::before")
        const icon = el.querySelector("svg")
        return {
          width: el.getBoundingClientRect().width,
          label: text?.getBoundingClientRect().x,
          spinner: spinner.content !== "none" && spinner.opacity === "1",
          icon: !!icon && getComputedStyle(icon).opacity === "1",
        }
      })
    const idle = await look()
    expect(idle).toMatchObject({ spinner: false, icon: true })
    const start = await button.evaluate((el) => {
      el.setAttribute("aria-busy", "true")
      for (const item of el.getAnimations({ subtree: true })) (item.pause(), (item.currentTime = 60))
      return getComputedStyle(el, "::before").opacity
    })
    expect(start).toBe("0")
    expect(await look()).toEqual(idle)
    await button.evaluate((el) => {
      for (const item of el.getAnimations({ subtree: true })) item.currentTime = 200
    })
    const busy = await look()
    expect(busy, name).toMatchObject({ spinner: true, icon: false })
    expect(Math.abs(busy.width - idle.width), name).toBeLessThanOrEqual(1)
    expect(Math.abs((busy.label ?? 0) - (idle.label ?? 0)), name).toBeLessThanOrEqual(1)
  }
  const T = process.env.LOOM_SHOT
  if (T) await page.locator(".wcp-commit:visible").screenshot({ path: T })
})
