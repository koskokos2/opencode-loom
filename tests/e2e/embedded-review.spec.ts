import { expect, test, type Page } from "@playwright/test"
import { openHost, run } from "./embedded-host"

const EDIT =
  "@@ -1,4 +1,4 @@\n one\n-  return fetchUser(id, false)\n+  return loadUser(id, true)\n three\n-const a = 1\n+const a = 2\n"

async function open(page: Page, options: { patch?: string; staged?: boolean; held?: string[]; view?: object } = {}) {
  await openHost(page)
  await run(
    page,
    (host, { patch, staged, held }) => {
      if (patch) host.patch = patch
      if (staged) Object.assign(host.files[0], { staged: "M", stagedAdded: 1, stagedDeleted: 1 })
      host.held.push(...(held ?? []))
      host.bind({ sessionId: "one", directory: "/repo", tab: "changes" })
    },
    options,
  )
  await expect(page.locator('.wcp-diff [data-idx="0"]').first()).toBeVisible()
}
const sent = (page: Page, method: string) =>
  run(page, (host, name) => host.requests.filter((request) => request.method === name).length, method)
const answer = (page: Page, method: string, value: object) =>
  run(
    page,
    (host, [name, reply]) => {
      const request = host.requests.filter((one) => one.method === name).at(-1)
      if (request) host.reply(request, reply)
    },
    [method, value] as const,
  )
const drafted = { ok: true, output: "", message: "Fix value" }
const message = (page: Page) => page.locator(".wcp-commit-input:visible")
const draft = (page: Page) => page.locator(".wcp-commit-draft:not(.wcp-commit-ship)").first()

test("a finished draft leaves the person in the comment they're writing", async ({ page }) => {
  await open(page, { staged: true, held: ["gitDraftCommit"] })
  await draft(page).click()
  await page.locator('.wcp-diff [data-idx="0"] .wcp-num').first().click()
  await page.locator(".wcp-sel-pill").getByText("Ask agent").click()
  await page.keyboard.type("please ren")
  await answer(page, "gitDraftCommit", drafted)
  await expect(message(page)).toHaveValue("Fix value")
  await page.keyboard.type("ame this")
  await expect(page.locator(".wcp-inline-input")).toHaveValue("please rename this")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect.poll(() => sent(page, "attachQuote")).toBe(1)
  expect(await sent(page, "gitCommit")).toBe(0)
})

test("a finished draft takes focus from a button or the diff", async ({ page }) => {
  await open(page, { staged: true, held: ["gitDraftCommit"] })
  await draft(page).click()
  await page.locator('.wcp-diff [data-idx="0"] .wcp-code').first().click()
  await answer(page, "gitDraftCommit", drafted)
  await expect(message(page)).toBeFocused()
})

test("only the rocket spins while it drafts and commits", async ({ page }) => {
  await open(page, { staged: true, held: ["gitDraftCommit", "gitCommit"] })
  await run(
    page,
    (host) => {
      host.answers.checkShipping = { ok: true }
      delete host.files[0].unstaged
      host.changed("v2")
    },
    undefined,
  )
  await expect(page.locator(".wcp-commit-link")).toHaveCount(0)
  const busy = page.locator('.wcp-commit button[aria-busy="true"]')
  await page.locator(".wcp-commit-ship").first().click()
  await expect.poll(() => sent(page, "gitDraftCommit")).toBe(1)
  await expect(busy).toHaveCount(1)
  await expect(busy).toHaveClass(/wcp-commit-ship/)
  await answer(page, "gitDraftCommit", { ...drafted, snapshot: "s" })
  await expect.poll(() => sent(page, "gitCommit")).toBe(1)
  await expect(busy).toHaveCount(1)
  await expect(busy).toHaveClass(/wcp-commit-ship/)
})

/** Selects from one place to another, copies with the keys and reads the clipboard back through the commit box. */
async function copied(page: Page, from: [string, number], to: [string, number]) {
  await page.evaluate(
    ([start, end]) => {
      const point = ([selector, at]: readonly [string, number]) => {
        const element = document.querySelector(selector)!
        const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        let left = at < 0 ? element.textContent.length : at
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const { length } = node.textContent!
          if (left <= length) return [node, left] as const
          left -= length
        }
        throw new Error(selector)
      }
      document.querySelector<HTMLElement>(".wcp-diff")!.focus()
      getSelection()!.setBaseAndExtent(...point(start), ...point(end))
    },
    [from, to] as const,
  )
  const selected = await page.evaluate(() => getSelection()!.toString())
  await page.keyboard.press("ControlOrMeta+c")
  // Copying changes nothing on screen.
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(selected)
  await message(page).fill("")
  await message(page).press("ControlOrMeta+v")
  return (await message(page).inputValue()).replace(/\n+/g, "\n").replace(/\n$/, "")
}
const edited = '.wcp-line[data-kind="blended"] .wcp-code'

test("copying from an edited line gives its new code", async ({ page }) => {
  await open(page, { patch: EDIT })
  await expect(page.locator(edited)).toHaveCount(2)
  expect(await copied(page, [edited, 0], [edited, -1])).toBe("  return loadUser(id, true)")
  // Backwards, and across several lines.
  expect(await copied(page, [edited, -1], [edited, 0])).toBe("  return loadUser(id, true)")
  expect(await copied(page, ['[data-idx="0"] .wcp-code', 0], ['[data-idx="3"] .wcp-code', -1])).toBe(
    "one\n  return loadUser(id, true)\nthree",
  )
})

test("copying only removed words gives those words", async ({ page }) => {
  await open(page, { patch: EDIT })
  const removed = `${edited} .wcp-wd-strike`
  const text = await page.locator(removed).first().textContent()
  expect(await copied(page, [removed, 0], [removed, -1])).toBe(text!)
})

test("copying an edited line by its number still gives its new code", async ({ page }) => {
  await open(page, { patch: EDIT })
  await page.evaluate(() => {
    const target = window as unknown as { opencode: { postMessage: (frame: { text: string }) => void } }
    const post = target.opencode.postMessage
    Object.assign(window, { sentFrames: [] })
    target.opencode.postMessage = (frame) => {
      ;(window as unknown as { sentFrames: string[] }).sentFrames.push(frame.text)
      post(frame)
    }
  })
  await page.locator('.wcp-line[data-kind="blended"] .wcp-num').first().click()
  await page.keyboard.press("ControlOrMeta+c")
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { sentFrames: string[] }).sentFrames))
    .toContainEqual(expect.stringContaining('"text":"  return loadUser(id, true)"'))
})
