import { test, expect } from "./support"

test("interaction budgets for the popup and cached session switches", async ({ page, loom }) => {
  await loom.open("ses_timeout")
  const dialog = page.getByRole("dialog", { name: await loom.t("title") })
  const popupTimes: number[] = []
  const switchTimes: number[] = []
  for (let i = 0; i < 12; i++) {
    const title = i % 2 ? "Investigate request timeouts" : "Update the readme"
    const row = loom.sidebar.getByRole("button", { name: title, exact: true })
    const switched = await row.evaluate(async (node, expected) => {
      if (!(node instanceof HTMLElement)) throw new Error("Missing session row")
      const start = performance.now()
      node.click()
      while (document.querySelector("h1")?.textContent !== expected || !document.querySelector("h1")?.offsetHeight) {
        if (performance.now() - start > 2000) throw new Error("Session didn't render")
        await new Promise(requestAnimationFrame)
      }
      return performance.now() - start
    }, title)
    const opened = await page.evaluate(async () => {
      const mac = /Mac/i.test(navigator.platform)
      const start = performance.now()
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "E",
          code: "KeyE",
          ctrlKey: !mac,
          metaKey: mac,
          shiftKey: true,
          cancelable: true,
        }),
      )
      while (!document.querySelector<HTMLElement>('[role="dialog"] input[type="search"]')?.offsetHeight) {
        if (performance.now() - start > 2000) throw new Error("Search didn't render")
        await new Promise(requestAnimationFrame)
      }
      return performance.now() - start
    })
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    if (i >= 2) {
      switchTimes.push(switched)
      popupTimes.push(opened)
    }
  }
  for (const [name, samples, budget] of [
    ["popup", popupTimes, 50],
    ["cached session", switchTimes, 100],
  ] as const) {
    const median = samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]
    console.log(`${name}: median ${median.toFixed(2)} ms (budget ${budget} ms)`)
    expect.soft(median, name).toBeLessThan(budget)
  }
})
