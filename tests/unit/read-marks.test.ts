import { expect, test } from "bun:test"
import { changeReadMarks, READ_MARKS_KEPT } from "../../src/pr-panel/read-marks"

const marks = (count: number, prefix = "") => Array.from({ length: count }, (_, i) => ({ id: prefix + i, at: i }))

test("marking a long conversation read keeps every mark, and undoing it brings back what was there", () => {
  let list = changeReadMarks([], "a/b#1", { read: marks(450) })
  expect(list[0].read).toHaveLength(450)
  list = changeReadMarks(list, "a/b#1", { read: [{ id: "3", at: 99 }], unread: ["7"] })
  expect(list[0].read).toHaveLength(449)
  expect(list[0].read.at(-1)).toEqual({ id: "3", at: 99 })
  expect(changeReadMarks(list, "a/b#1", { unread: marks(450).map(({ id }) => id) })).toEqual([])
})

test("saved marks stay bounded, dropping the PRs changed longest ago", () => {
  let list = changeReadMarks([], "a/b#1", { read: marks(10) })
  list = changeReadMarks(list, "a/b#2", { read: marks(10) })
  list = changeReadMarks(list, "a/b#1", { unread: ["0"] })
  list = changeReadMarks(list, "a/b#3", { read: marks(READ_MARKS_KEPT - 9) })
  expect(list.map(({ key }) => key)).toEqual(["a/b#1", "a/b#3"])
  list = changeReadMarks(list, "a/b#4", { read: marks(READ_MARKS_KEPT + 5) })
  expect(list.map(({ key, read }) => [key, read.length])).toEqual([["a/b#4", READ_MARKS_KEPT]])
})
