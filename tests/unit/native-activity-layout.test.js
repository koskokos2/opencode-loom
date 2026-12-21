import { expect, test } from "bun:test"
import { foldedGroups } from "../../gui/activity-layout"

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
  expect([...foldedGroups(sizes, true)]).toEqual(["waiting", "running", "unread", "pr"])
})

test("resizing the strip folds marks in priority order and restores them when it grows", () => {
  const sizes = { waiting: 3, running: 3, unread: 3, pr: 4 }
  expect([...foldedGroups(sizes, false, 320)]).toEqual([])
  expect([...foldedGroups(sizes, false, 120)]).toEqual(["running", "unread", "pr", "waiting"])
  expect([...foldedGroups(sizes, false, 320)]).toEqual([])
})
