import { expect, test, type Page } from "@playwright/test"
import { openHost, run } from "./embedded-host"

// "gone" and "added" are too unlike to be drawn as one row, as the edited line is.
const PATCH =
  "@@ -1,7 +1,9 @@\n one\n+two\n+\n+  three\n four\n-const before = foo(1)\n+const after = foo(1)\n seven\n-gone\n eight\n nine\n"
const unified = ["one", "two", "", "  three", "four", "const after = foo(1)", "seven", "gone", "eight", "nine"]
const right = ["one", "two", "", "  three", "four", "const after = foo(1)", "seven", "eight", "nine"]
const left = ["one", "four", "const before = foo(1)", "seven", "gone", "eight", "nine"]
const long = (count: number, changed: (line: number) => boolean) =>
  `@@ -1,${count} +1,${count * 2} @@\n${Array.from({ length: count }, (_, i) => ` line ${i + 1}\n${changed(i + 1) ? `+new ${i + 1}\n` : ""}`).join("")}`

async function open(page: Page, options: { patch?: string; files?: number; split?: boolean; wrap?: boolean } = {}) {
  await page.setViewportSize({ width: 1100, height: 800 })
  await openHost(page, { files: options.files ?? 1 })
  await run(
    page,
    (host, patch) => {
      host.patch = patch
      host.bind({ sessionId: "one", directory: "/repo", tab: "changes" })
    },
    options.patch ?? PATCH,
  )
  await expect(page.locator(".wcp-diff [data-idx]").first()).toBeVisible()
  if (options.split) await page.locator(".wcp-view-group button").first().click()
  if (options.wrap) {
    await page.locator(".wcp-more button").first().click()
    await page.getByRole("menuitemcheckbox", { name: "Word wrap" }).click()
    await page.keyboard.press("Escape")
    await expect(page.locator(".wcp-lines[data-wrap]").first()).toBeVisible()
  }
}
const codeOf = (page: Page, text: string | RegExp, side?: string) =>
  page.locator(`.wcp-diff ${side ? `[data-side="${side}"] ` : ""}.wcp-code`).filter({ hasText: text })
/** Just inside the start or end of a line's text. */
async function edge(page: Page, text: string, end: "start" | "end", side?: string, which = 0) {
  return codeOf(page, text, side)
    .nth(which)
    .evaluate((code, at) => {
      const range = document.createRange()
      range.selectNodeContents(code)
      const box = range.getBoundingClientRect()
      return { x: at === "start" ? box.left + 1 : box.right - 1, y: box.top + 8 }
    }, end)
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await page.mouse.up()
}
async function copied(page: Page) {
  await page.keyboard.press("ControlOrMeta+c")
  await page.evaluate(() => {
    const box = document.createElement("textarea")
    box.id = "pasted"
    document.body.append(box)
    box.focus()
  })
  await page.keyboard.press("ControlOrMeta+v")
  const text = await page.locator("#pasted").inputValue()
  await page.locator("#pasted").evaluate((box) => box.remove())
  return text
}
/** The lines that look selected, by the text the browser would itself take from them. */
const looksSelected = (page: Page) =>
  page.evaluate(() =>
    String(getSelection())
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  )

test("dragging over code copies exactly that code, either way", async ({ page }) => {
  await open(page)
  const [from, to] = [await edge(page, "one", "start"), await edge(page, "nine", "end")]
  await drag(page, from, to)
  expect(await copied(page)).toBe(unified.join("\n"))
  await drag(page, to, from)
  expect(await copied(page)).toBe(unified.join("\n"))
})

for (const [side, lines] of [
  ["left", left],
  ["right", right],
] as const)
  test(`dragging in the ${side} half of split view copies and selects only that half`, async ({ page }) => {
    await open(page, { split: true })
    const [from, to] = [await edge(page, "one", "start", side), await edge(page, "nine", "end", side)]
    await drag(page, from, to)
    expect(await looksSelected(page)).toEqual(lines.filter(Boolean).map((line) => line.trim()))
    expect(await copied(page)).toBe(lines.join("\n"))
    await drag(page, to, from)
    expect(await copied(page)).toBe(lines.join("\n"))
  })

test("part of an edited line is copied as it now reads", async ({ page }) => {
  await open(page)
  await codeOf(page, "after").locator(".wcp-wd-add").first().dblclick()
  expect((await copied(page)).trim()).toBe("after")
  await codeOf(page, "after").click({ clickCount: 3 })
  expect(await copied(page)).toMatch(/^const after = foo\(1\)\n?$/)
})

test("the keyboard extends a selection, and selecting everything copies only code", async ({ page }) => {
  await open(page)
  const start = await edge(page, "one", "start")
  await drag(page, start, await edge(page, "one", "end"))
  await page.keyboard.press("Shift+ArrowRight")
  await page.keyboard.press("Shift+ArrowRight")
  expect(await copied(page)).toBe("one\nt")
  await page.mouse.click(start.x, start.y)
  await page.keyboard.press("ControlOrMeta+a")
  expect(await copied(page)).toBe(unified.join("\n"))
})

test("selecting everything in split view takes the new side", async ({ page }) => {
  await open(page, { split: true })
  await page.locator(".wcp-diff").focus()
  await page.keyboard.press("ControlOrMeta+a")
  expect(await copied(page)).toBe(right.join("\n"))
})

test("a drag over two files and folded lines copies the code shown", async ({ page }) => {
  await open(page, { files: 2, patch: long(20, (line) => line === 2 || line === 19) })
  await expect(page.locator(".wcp-gap")).toHaveCount(2)
  await drag(page, await edge(page, "line 18", "start"), await edge(page, "new 2", "end", undefined, 1))
  expect(await copied(page)).toBe(["line 18", "line 19", "new 19", "line 20", "line 1", "line 2", "new 2"].join("\n"))
})

/** Text of the first and last lines that look selected among those mounted. */
const selectedEnds = (page: Page) => looksSelected(page).then((lines) => [lines.at(0), lines.at(-1)])
const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `new ${from + i}`).join("\n")
const scrollBy = async (page: Page, by: number) => {
  await page.mouse.wheel(0, by)
  await page.waitForTimeout(150)
}

for (const wrap of [false, true])
  test(`a selection keeps lines scrolled away in a long ${wrap ? "wrapped " : ""}file`, async ({ page }) => {
    const patch = `@@ -0,0 +1,900 @@\n${Array.from({ length: 900 }, (_, i) => `+new ${i + 1}${wrap && i % 9 === 0 ? ` ${"word ".repeat(60)}` : ""}\n`).join("")}`
    const lines = (from: number, to: number) =>
      patch
        .split("\n")
        .slice(from, to + 1)
        .map((line) => line.slice(1))
        .join("\n")
    await open(page, { patch, wrap })
    const from = await edge(page, "new 5", "start")
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 10, from.y + 40)
    for (let i = 0; i < 6; i++) await scrollBy(page, 1000)
    await expect(codeOf(page, /^new 5$/)).toHaveCount(0)
    // The last line taken is wherever the pointer ends up.
    const box = await page.locator(".wcp-diff").boundingBox()
    await page.mouse.move(from.x + 100, (box?.y ?? 0) + 300, { steps: 4 })
    await page.mouse.up()
    const last = await page.evaluate(() => {
      const node = getSelection()?.focusNode
      const row = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-idx]")
      return Number(row?.dataset.idx) + 1
    })
    expect(last).toBeGreaterThan(100)
    const text = await copied(page)
    expect(text.startsWith(lines(5, last - 1))).toBe(true)
    expect(text.split("\n")).toHaveLength(last - 4)
  })

test("a selection scrolled out of sight is still there, no larger, when scrolled back to", async ({ page }) => {
  await open(page, { patch: `@@ -0,0 +1,900 @@\n${numbered(1, 900).replace(/^/gm, "+")}\n` })
  await drag(page, await edge(page, "new 5", "start"), await edge(page, "new 12", "end"))
  await scrollBy(page, 9000)
  await expect(codeOf(page, /^new 5$/)).toHaveCount(0)
  await page.evaluate(() => {
    const target = window as unknown as { taken?: string }
    document.addEventListener("copy", (event) => (target.taken = event.clipboardData?.getData("text/plain")), {
      once: true,
    })
  })
  await page.keyboard.press("ControlOrMeta+c")
  expect(await page.evaluate(() => (window as unknown as { taken?: string }).taken)).toBe(numbered(5, 12))
  await scrollBy(page, -9000)
  expect(await selectedEnds(page)).toEqual(["new 5", "new 12"])
  expect(await copied(page)).toBe(numbered(5, 12))
})

test("a drag past many files keeps those scrolled away", async ({ page }) => {
  await open(page, { files: 40, patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n" })
  const from = await edge(page, "b", "start")
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 5, from.y + 22)
  for (let i = 0; i < 8; i++) await scrollBy(page, 400)
  await expect(page.locator('.wcp-file[data-path="src/file-0.ts"]')).toHaveCount(0)
  await page.mouse.move(from.x + 6, from.y + 200, { steps: 4 })
  await page.mouse.up()
  const text = await copied(page)
  expect(text.split("\n").length).toBeGreaterThan(60)
  expect(`a\n${text}`).toBe("a\nb\nc\n".repeat(40).slice(0, text.length + 2))
})

test("selecting everything takes the whole of a long file", async ({ page }) => {
  await open(page, { patch: `@@ -0,0 +1,900 @@\n${numbered(1, 900).replace(/^/gm, "+")}\n` })
  await page.locator(".wcp-diff").focus()
  await page.keyboard.press("ControlOrMeta+a")
  expect(await copied(page)).toBe(numbered(1, 900))
})
