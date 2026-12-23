import { expect, test } from "bun:test"
import { prSelection } from "../../gui/pr-selection"

function picker() {
  let text = ""
  let visible = true
  let time = 1_000
  const events = {}
  const signal = (name) => ({
    Connect: (fn) => {
      events[name] = fn
    },
  })
  const editor = {
    Text: () => text,
    SetText: (value) => {
      text = value
      events.change()
    },
    Changed: signal("change"),
    KeyPressed: signal("key"),
    Submitted: signal("submit"),
  }
  const opened = []
  const menus = []
  const reader = {
    open: (pr) => opened.push(pr.number),
    markMenu: (pr, event, tickets, current) => menus.push({ number: pr.number, current }),
  }
  const selection = prSelection(
    editor,
    reader,
    () => visible,
    () => {},
    () => time,
  )
  const update = (...clusters) =>
    selection.update(
      text,
      clusters.map((numbers) => ({
        rows: numbers.map((number) => ({ key: `example/demo#${number}`, pr: { number } })),
      })),
    )
  return {
    editor,
    events,
    opened,
    menus,
    update,
    reset: selection.reset,
    wait: (ms) => (time += ms),
    hide: () => {
      visible = false
    },
  }
}
test("PR selection follows ticket order, survives reordering, and wraps", () => {
  const { update, events, opened, menus, hide } = picker()
  update([1, 3], [2])
  events.key("ArrowDown")
  expect(update([2], [1, 3])).toEqual({ clusterIndex: 1, highlighted: "example/demo#3" })
  events.key("mod+.")
  expect(menus[0].number).toBe(3)
  events.key("ArrowDown")
  events.submit()
  expect(opened).toEqual([2])
  // Its menu still works after the PR leaves the list, until Sessions closes.
  update([1, 2])
  expect(menus[0].current()).toBe(true)
  hide()
  expect(menus[0].current()).toBe(false)
})
test("PR submit ignores stale results but accepts a pasted link before the next render", () => {
  const { update, events, editor, opened, hide } = picker()
  update([1])
  editor.SetText("other")
  events.submit()
  editor.SetText("https://github.com/example/demo/pull/8")
  events.submit()
  hide()
  events.submit()
  expect(opened).toEqual([8])
})
test("a picked PR that leaves the list leaves nothing picked until it returns or the keyboard moves", () => {
  const { update, events, opened, menus } = picker()
  update([1, 2, 3])
  events.key("ArrowDown")
  expect(update([1], [3]).clusterIndex).toBe(-1)
  events.submit()
  events.key("mod+.")
  events.key("Shift+Enter")
  update([])
  update([1, 3])
  events.submit()
  expect(opened).toEqual([])
  expect(menus).toEqual([])
  update([1, 2, 3])
  events.submit()
  update([1, 3])
  events.key("ArrowUp")
  events.submit()
  expect(opened).toEqual([2, 1])
})
test("the arrow keys go on from where the picked PR was", () => {
  const { update, events, opened } = picker()
  const after = (key, ...left) => {
    update([1, 2, 3, 4])
    events.key(key)
    update(left)
  }
  events.key("ArrowDown")
  after("ArrowDown", 1, 3, 4)
  events.key("ArrowDown")
  events.submit()
  // From 3 to 4, which then goes along with 3: down wraps to the top and up takes the last one.
  after("ArrowDown", 1, 2)
  events.key("ArrowDown")
  events.submit()
  after("ArrowUp", 1, 2)
  events.key("ArrowUp")
  events.submit()
  expect(opened).toEqual([3, 1, 2])
})
test("a first PR nobody picked gives way to the new first one, which Enter opens once it could be seen", () => {
  const { update, events, opened, wait, editor } = picker()
  update([1, 2])
  expect(update([2, 3])).toEqual({ highlighted: "example/demo#2", clusterIndex: 0 })
  events.submit()
  wait(399)
  update([2, 3])
  events.submit()
  expect(opened).toEqual([])
  wait(1)
  events.submit()
  // Also when the list was empty in between.
  update([])
  update([4, 5])
  events.submit()
  expect(opened).toEqual([2])
  // Moving to a PR, or searching, is the person's own doing.
  events.key("ArrowDown")
  events.submit()
  editor.SetText("six")
  update([6])
  events.submit()
  expect(opened).toEqual([2, 5, 6])
})
test("a new search or source picks its first PR after the picked one is gone", () => {
  const { update, events, editor, opened, reset } = picker()
  update([1, 2])
  events.key("ArrowDown")
  update([1])
  editor.SetText("other")
  update([3, 4])
  events.submit()
  events.key("ArrowDown")
  update([3])
  reset()
  update([5, 6])
  events.submit()
  expect(opened).toEqual([3, 5])
})
