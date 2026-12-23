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
async function edge(page: Page, text: string | RegExp, end: "start" | "end", side?: string, which = 0) {
  return codeOf(page, text, side)
    .nth(which)
    .evaluate((code, at) => {
      const range = document.createRange()
      range.selectNodeContents(code)
      const box = range.getBoundingClientRect()
      return { x: at === "start" ? box.left + 1 : box.right - 1, y: box.top + 8 }
    }, end)
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, release = true) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  if (release) await page.mouse.up()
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

/** Holds back the colours of lines scrolled into view until they're let in. */
async function holdColours(page: Page) {
  await page.evaluate(() => {
    const waiting: (() => void)[] = []
    const later = window.setTimeout.bind(window)
    const held = (fn: () => void, ms?: number) => (ms === 40 ? -waiting.push(fn) : later(fn, ms))
    Object.assign(window, { setTimeout: held, colour: () => waiting.splice(0).forEach((fn) => fn()) })
  })
}
const letColoursIn = (page: Page) => page.evaluate(() => (window as unknown as { colour: () => void }).colour())
const statement = (line: number) => `const v${line} = fn(${line}, "s")`

for (const during of [true, false])
  test(`colours arriving ${during ? "during" : "after"} a drag leave its ends where they are`, async ({ page }) => {
    const count = 3000
    const lines = Array.from({ length: count }, (_, i) => `+${statement(i + 1)}\n`).join("")
    await open(page, { patch: `@@ -0,0 +1,${count} @@\n${lines}` })
    await holdColours(page)
    await page.mouse.move(500, 400)
    await page.mouse.wheel(0, 20_000)
    const first = page.locator('.wcp-diff [data-idx="920"] .wcp-code')
    await expect(first).toBeAttached()
    await first.evaluate((row) => row.scrollIntoView({ block: "center" }))
    await expect(first.locator("[style*=color]")).toHaveCount(0)
    const spot = (index: number, chars: number) =>
      page.locator(`.wcp-diff [data-idx="${index}"] .wcp-code`).evaluate((code, at) => {
        const range = document.createRange()
        range.setStart(code.firstChild ?? code, at)
        const box = range.getBoundingClientRect()
        return { x: box.left, y: box.top + 8 }
      }, chars)
    const [from, to] = [await spot(920, 6), await spot(923, 9)]
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 5 })
    if (!during) await page.mouse.up()
    await letColoursIn(page)
    await expect(first.locator("[style*=color]").first()).toBeAttached()
    if (during) await page.mouse.up()
    const want = [statement(921).slice(6), statement(922), statement(923), statement(924).slice(0, 9)]
    expect(await looksSelected(page)).toEqual(want)
    expect(await copied(page)).toBe(want.join("\n"))
  })

const added = (lines: string[]) => `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`
const plain = Array.from({ length: 30 }, (_, i) => `new ${i + 1}`)
/** The first file is read again with these lines. */
async function rewrite(page: Page, lines: string[]) {
  await run(
    page,
    (host, patch) => {
      host.patch = patch
      host.files = host.files.map((file, i) => (i === 0 ? { ...file, stamp: patch } : file))
      host.changed(patch)
    },
    added(lines),
  )
  await expect(page.locator(".wcp-file").first().locator("[data-idx]")).toHaveCount(lines.length)
}

for (const during of [false, true]) {
  const when = during ? "during a drag" : "after it"
  test(`lines added above a selection ${when} leave it on its own lines`, async ({ page }) => {
    await open(page, { patch: added(plain) })
    await drag(page, await edge(page, /^new 5$/, "start"), await edge(page, /^new 8$/, "end"), !during)
    await rewrite(page, ["top", "more", ...plain])
    expect(await looksSelected(page)).toEqual(plain.slice(4, 8))
    if (during) {
      const to = await edge(page, /^new 11$/, "end")
      await page.mouse.move(to.x, to.y, { steps: 3 })
      await page.mouse.up()
    }
    expect(await copied(page)).toBe(plain.slice(4, during ? 11 : 8).join("\n"))
  })

  test(`a selection is cleared when its lines change ${when}`, async ({ page }) => {
    await open(page, { patch: added(plain) })
    await drag(page, await edge(page, /^new 5$/, "start"), await edge(page, /^new 8$/, "end"), !during)
    await rewrite(page, ["top", ...plain.slice(0, 5), "other", ...plain.slice(6)])
    expect(await looksSelected(page)).toEqual([])
    if (during) {
      const to = await edge(page, /^new 11$/, "end")
      await page.mouse.move(to.x, to.y, { steps: 3 })
      await page.mouse.up()
      expect(await looksSelected(page)).toEqual([])
    }
    await drag(page, await edge(page, /^new 9$/, "start"), await edge(page, /^new 10$/, "end"))
    expect(await copied(page)).toBe("new 9\nnew 10")
  })
}

test("a selection is cleared when its file leaves the list, and kept when another does", async ({ page }) => {
  await open(page, { patch: added(["a", "b", "c"]), files: 4 })
  const leave = async (path: string) => {
    await run(
      page,
      (host, gone) => {
        host.files = host.files.filter((file) => file.path !== gone)
        host.changed(`without ${gone}`)
      },
      path,
    )
    await expect(page.locator(`.wcp-file[data-path="${path}"]`)).toHaveCount(0)
  }
  await drag(page, await edge(page, "b", "start", undefined, 1), await edge(page, "b", "end", undefined, 2))
  await leave("src/file-0.ts")
  expect(await looksSelected(page)).toEqual(["b", "c", "a", "b"])
  expect(await copied(page)).toBe("b\nc\na\nb")
  await drag(page, await edge(page, "b", "start", undefined, 0), await edge(page, "b", "end", undefined, 1))
  await leave("src/file-1.ts")
  expect(await looksSelected(page)).toEqual([])
})

const HALVES = "@@ -1,4 +1,6 @@\n one\n+two\n+three\n four\n-gone gone gone\n five\n six\n+seven\n"
test("a drag from an empty half selects its side from the nearest code", async ({ page }) => {
  await open(page, { split: true, patch: HALVES })
  const empty = async (which: number) => {
    const box = await page.locator('.wcp-split-cell[data-side="left"][data-kind="empty"]').nth(which).boundingBox()
    return { x: (box?.x ?? 0) + 120, y: (box?.y ?? 0) + 8 }
  }
  await drag(page, await empty(0), await edge(page, "five", "end", "left"))
  expect(await looksSelected(page)).toEqual(["four", "gone gone gone", "five"])
  expect(await copied(page)).toBe("four\ngone gone gone\nfive")
  await drag(page, await empty(2), await edge(page, "gone gone", "start", "left"))
  expect(await looksSelected(page)).toEqual(["gone gone gone", "five", "six"])
  expect(await copied(page)).toBe("gone gone gone\nfive\nsix")
  await drag(page, await edge(page, "one", "start", "left"), await empty(1))
  expect(await copied(page)).toBe("one")
  await drag(page, await empty(0), await empty(1))
  expect(await page.evaluate(() => getSelection()?.isCollapsed)).toBe(true)
})

for (const split of [false, true])
  test(`a drag from the blank space right of ${split ? "split " : ""}code starts at the line's end`, async ({
    page,
  }) => {
    await open(page, { split })
    const side = split ? "right" : undefined
    const { y } = await edge(page, "two", "end", side)
    await drag(page, { x: 700, y }, await edge(page, "four", "end", side))
    // The line break after "two" itself is taken in split view only.
    expect((await copied(page)).trim()).toBe("three\nfour")
    await drag(page, { x: 700, y }, await edge(page, "one", "start", side))
    expect((await copied(page)).trim()).toBe("one\ntwo")
  })
