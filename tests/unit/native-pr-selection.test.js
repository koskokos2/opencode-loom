import { expect, test } from "bun:test"
import { prSelection } from "../../gui/pr-selection"

function picker() {
  let text = ""
  let visible = true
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
  update([1, 4])
  events.key("ArrowDown")
  events.submit()
  expect(opened).toEqual([2, 3, 1])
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
