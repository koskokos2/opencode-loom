import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { tasks } from "../support/tasks"

mock.module("@opencode/ui", () => ({
  button: (props) => ({ type: "button", props }),
  iconButton: (props) => ({ type: "iconButton", props }),
  loader: (props) => ({ type: "loader", props }),
  box: (props, children) => ({ type: "box", props, children }),
}))
const { busyButtons } = await import("../../gui/busy-buttons")

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("a button dims as its work starts, then adds a spinner without changing its words", () => {
  let redraws = 0
  const buttons = busyButtons(() => redraws++)
  const draw = (busy) => buttons.button({ key: "save", text: "Save", busy }).props
  expect(draw(false)).toMatchObject({ text: "Save", disabled: undefined })
  expect(draw(true)).toMatchObject({ text: "Save", disabled: true })
  expect(draw(true).loading).toBeUndefined()
  expect([...timers.waiting].map((timer) => timer.seconds)).toEqual([0.12])
  timers.step()
  expect(redraws).toBe(1)
  expect(draw(true)).toMatchObject({ text: "Save", loading: true })
  expect(draw(false).loading).toBeUndefined()
})

test("work that is over right away never shows a spinner, and the next work waits again", () => {
  let redraws = 0
  const buttons = busyButtons(() => redraws++)
  expect(buttons.spins("save", true)).toBe(false)
  expect(buttons.spins("save", false)).toBe(false)
  expect(timers.waiting.size).toBe(0)
  expect(buttons.spins("save", true)).toBe(false)
  timers.step()
  expect([redraws, buttons.spins("save", true), buttons.spins("other", true)]).toEqual([1, true, false])
})

test("an icon's spinner is centred in a box as large as its button", () => {
  const buttons = busyButtons()
  for (const [size, side] of [
    ["small", 24],
    [undefined, 28],
  ]) {
    const props = { key: "refresh" + side, icon: "refresh", label: "Refresh", size, busy: true }
    expect(buttons.icon(props)).toMatchObject({ type: "iconButton", props: { disabled: true } })
    timers.step()
    expect(buttons.icon(props)).toMatchObject({
      type: "box",
      props: { w: side, h: side, center: true, label: "Refresh" },
      children: [{ type: "loader", props: { size: 14 } }],
    })
  }
})
