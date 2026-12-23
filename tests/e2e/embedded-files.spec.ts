import { expect, test, type Page } from "@playwright/test"
import { openHost, run } from "./embedded-host"

const bind = (page: Page) =>
  run(page, (host) => host.bind({ sessionId: "one", directory: "/repo", tab: "changes" }), undefined)

test("a long file with far-apart edits keeps its colours", async ({ page }) => {
  await openHost(page)
  // Short lines, so the whole patch fits one message to the page.
  const patch = `@@ -1,8000 +1,8000 @@\n${Array.from({ length: 8000 }, (_, i) => (i % 700 === 350 ? `-let a = 1\n+let a = "2"\n` : ` let a = 1\n`)).join("")}`
  await run(page, (host, value) => (host.patch = value), patch)
  await bind(page)
  await expect(page.locator(".wcp-diff [data-idx]").first()).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator(".wcp-diff .wcp-code")
        .evaluateAll((codes) => codes.filter((code) => !code.querySelector('[style*="--syntax-"]')).length),
    )
    .toBe(0)
})

test("Refresh reads an image again whose LFS object wasn't downloaded, and nothing else does", async ({ page }) => {
  await openHost(page)
  await run(
    page,
    (host) => {
      host.files[0].path = "pic.png"
      host.answers.gitFileDiff = { patch: "", binary: true, tooLarge: false, lfs: true, oldSize: 5, newSize: 6 }
      const missing = { size: 5, lfs: true, reason: "lfsMissing" }
      host.answers.gitFileImage = { old: missing, new: missing }
    },
    undefined,
  )
  await bind(page)
  const reads = () =>
    run(page, (host) => host.requests.filter((request) => request.method === "gitFileImage").length, undefined)
  const missing = page.getByText("LFS object not downloaded")
  await expect(missing).toHaveCount(2)
  await run(page, (host) => host.changed("v2"), undefined)
  // Longer than the page's own retries and polls.
  await page.waitForTimeout(5500)
  expect(await reads()).toBe(1)
  await run(
    page,
    (host) => {
      const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      host.answers.gitFileImage = { old: { size: 5, lfs: true, data }, new: { size: 5, lfs: true, data } }
    },
    undefined,
  )
  const refresh = async () => {
    await page.locator(".wcp-more button").first().click()
    await page.getByRole("menuitem", { name: "Refresh" }).click()
  }
  await refresh()
  await expect(missing).toHaveCount(0)
  await refresh()
  await page.waitForTimeout(300)
  expect(await reads()).toBe(2)
})
