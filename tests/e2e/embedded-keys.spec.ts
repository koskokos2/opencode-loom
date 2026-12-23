import { expect, test, type Page } from "@playwright/test"
import { openHost, run, type Tab } from "./embedded-host"

const changes: Tab = { sessionId: "one", directory: "/repo", tab: "changes" }
const top = (page: Page) => page.locator(".wcp-diff").evaluate((diff) => diff.scrollTop)
const code = (page: Page, index: number) => page.locator(`.wcp-diff [data-idx="${index}"]`).first()
async function open(page: Page) {
  await openHost(page, { files: 20 })
  await run(page, (host, tab) => host.bind(tab), changes)
  await expect(code(page, 0)).toBeVisible()
}
async function expectStill(page: Page, before: number) {
  // Long enough for a key's smooth scroll to have started.
  await page.waitForTimeout(250)
  expect(await top(page)).toBe(before)
}

for (const [name, target] of [
  ["code", '[data-idx="0"] .wcp-code'],
  ["a line number", '[data-idx="0"] .wcp-num'],
] as const)
  test(`the scrolling keys work after a click on ${name}, without a focus ring`, async ({ page }) => {
    await open(page)
    const diff = page.locator(".wcp-diff")
    await diff.locator(target).first().click()
    for (const key of ["PageDown", "Space", "ArrowDown", "End"]) {
      const before = await top(page)
      await page.keyboard.press(key)
      await expect.poll(() => top(page)).toBeGreaterThan(before)
      // The next key counts from where this one's scroll ends.
      await page.waitForTimeout(400)
    }
    expect(await diff.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none")
    await page.keyboard.press("Home")
    await expect.poll(() => top(page)).toBe(0)
  })

test("Space keeps to the button, checkbox or text box that has focus", async ({ page }) => {
  await open(page)
  await code(page, 0).locator(".wcp-code").click()
  await page.locator(".wcp-explain-caret").first().focus()
  await page.keyboard.press("Space")
  await expect(page.getByRole("menuitem", { name: "Ask agent" })).toBeVisible()
  await expectStill(page, 0)
  await page.getByRole("menuitem", { name: "Ask agent" }).focus()
  await page.keyboard.press("Space")
  const box = page.locator(".wcp-inline-input")
  await expect(box).toBeFocused()
  await page.keyboard.type("a b")
  await expect(box).toHaveValue("a b")
  await expectStill(page, 0)
  await page.locator(".wcp-file-head .wcp-check").first().focus()
  await page.keyboard.press("Space")
  await expect.poll(() => run(page, (host) => host.requests.some((r) => r.method === "gitStage"), undefined)).toBe(true)
  await expectStill(page, 0)
})

test("text can still be selected, and Escape and copying lines still work from the diff", async ({ page }) => {
  await open(page)
  await code(page, 0).locator(".wcp-code").dblclick()
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe("one")
  await code(page, 0).locator(".wcp-num").first().click()
  await expect(page.locator("[data-selected]")).toHaveCount(1)
  await page.evaluate(() => {
    const target = window as unknown as {
      copied: string[]
      opencode: { postMessage: (frame: { text?: string }) => void }
    }
    target.copied = []
    const post = target.opencode.postMessage
    target.opencode.postMessage = (frame) => {
      if (frame.text?.includes('"kind":"copy"')) target.copied.push(frame.text)
      post(frame)
    }
  })
  await page.keyboard.press("ControlOrMeta+c")
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { copied: string[] }).copied.map((text) => JSON.parse(text).text)),
    )
    .toEqual(["one"])
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-selected]")).toHaveCount(0)
})
