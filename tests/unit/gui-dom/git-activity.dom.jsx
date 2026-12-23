import { expect, test } from "bun:test"
import { ActivityTimeline } from "../../../src/gui/git/activity-timeline"
import { click, context, settle, show } from "./support"

const entry = (n, extra) => ({
  ...{ at: Date.UTC(2026, 0, 1, 12, n), action: "commit", ok: true, duration: 5, subject: `Change ${n}` },
  ...{ from: "main", to: "main", before: "", after: String(n).repeat(40), available: false, reflog: false },
  ...extra,
})
const toggles = () => [...document.querySelectorAll(".wts-activity-toggle")]
const open = () =>
  toggles()
    .filter((toggle) => toggle.getAttribute("aria-expanded") === "true")
    .map((toggle) => toggle.querySelector(".wts-activity-headline").textContent)
const refresh = async () => {
  click(document.querySelector('[aria-label="prs.refresh"]'))
  await settle()
}

test("an expanded entry stays open through a refresh, also with newer entries above it", async () => {
  let entries = [entry(2), entry(1)]
  let fails = false
  const rpc = {
    gitActivity: async () => {
      if (fails) throw new Error("Offline")
      return structuredClone({ entries })
    },
  }
  const dispose = show(() => <ActivityTimeline ctx={context()} directory="/work" rpc={rpc} />)
  await settle()
  click(toggles()[1])
  expect(open()).toEqual(["Change 1"])
  await refresh()
  expect(open()).toEqual(["Change 1"])
  entries = [entry(3), ...entries]
  await refresh()
  expect(toggles()).toHaveLength(3)
  expect(open()).toEqual(["Change 1"])
  fails = true
  await refresh()
  expect(open()).toEqual(["Change 1"])
  fails = false
  click(toggles()[2])
  await refresh()
  expect(open()).toEqual([])
  dispose()
})
