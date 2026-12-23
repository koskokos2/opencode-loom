import { expect, test } from "bun:test"
import { foldedGroups, leadInset } from "../../gui/activity-layout"

test("activity keeps waiting marks and folds running, unread, then pull requests as space runs out", () => {
  const sizes = { waiting: 3, running: 3, unread: 3 }
  const groups = (pr) => [...foldedGroups({ ...sizes, pr }, false)]
  expect(groups(1)).toEqual([])
  expect(groups(2)).toEqual(["running"])
  expect(groups(3)).toEqual(["running", "unread"])
  expect(groups(4)).toEqual(["running", "unread", "pr"])
})

test("large session groups and explicit Counts fold independently of available space", () => {
  const sizes = { waiting: 4, running: 1, unread: 1, pr: 4 }
  expect([...foldedGroups(sizes, false)]).toEqual(["waiting"])
  expect([...foldedGroups(sizes, true)]).toEqual(["waiting", "error", "running", "unread", "pr"])
})

test("failed marks outlast everything except waiting ones", () => {
  const sizes = { waiting: 2, error: 2, running: 2, unread: 2, pr: 2 }
  const folds = (width) => [...foldedGroups(sizes, false, width)]
  expect(folds(185)).not.toContain("error")
  expect(folds(1)).toEqual(["running", "unread", "pr", "error", "waiting"])
})

test("resizing the strip folds marks in priority order and restores them when it grows", () => {
  const sizes = { waiting: 3, running: 3, unread: 3, pr: 4 }
  expect([...foldedGroups(sizes, false, 320)]).toEqual([])
  expect([...foldedGroups(sizes, false, 120)]).toEqual(["running", "unread", "pr", "waiting"])
  expect([...foldedGroups(sizes, false, 320)]).toEqual([])
})

test("the first mark is centred over the folder and pin icons whatever its size", () => {
  const widths = { waiting: 12, error: 12, running: 10, unread: 7, pr: 14 }
  for (const [kind, width] of Object.entries(widths)) expect(leadInset(kind) + 3 + width / 2).toBe(8 + 14 / 2)
})
