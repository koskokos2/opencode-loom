import { afterEach, beforeEach, expect, test } from "bun:test"
import { settled, treeScroll } from "../../gui/tree-scroll"

const previous = globalThis.task
let timers
beforeEach(() => {
  timers = new Set()
  globalThis.task = {
    delay(_, run) {
      const handle = { run, cancel: () => timers.delete(handle) }
      timers.add(handle)
      return handle
    },
  }
})
afterEach(() => {
  globalThis.task = previous
})
function elapse() {
  for (const timer of [...timers]) {
    timers.delete(timer)
    timer.run()
  }
}

const rows = (count, prefix = "r") => Array.from({ length: count }, (_, i) => prefix + i)
function setup(keys = rows(100)) {
  const scroll = treeScroll(() => {})
  let state = { filter: "", narrowed: false, known: () => false }
  let current = keys
  function update(next = current, change = {}) {
    current = next
    state = { ...state, ...change }
    scroll.update(next, state)
    return scroll.index()
  }
  function look(first, last) {
    scroll.onScroll({ y: first * 30 })
    scroll.onVisibleRows({ first, last })
  }
  const hostKeys = () => current.map((_, i) => scroll.rowKey(i))
  update()
  look(0, 10)
  return { scroll, update, look, hostKeys }
}

test("rows shifting around the open session don't reveal it again", () => {
  const { update, look } = setup()
  expect(update(undefined, { active: "r80" })).toBe(80)
  expect(update(["new", ...rows(100)])).toBe(81)
  elapse()
  expect(update()).toBeUndefined()
  look(20, 30)
  expect(update(rows(100).slice(5))).toBeUndefined()
  // The same number has to pass through undefined to reveal another row.
  expect(update(undefined, { active: "r86" })).toBe(81)
})

test("a neighbour takes over the anchor when the first visible row moves or goes away", () => {
  const { update, look, hostKeys } = setup()
  look(50, 60)
  const moved = ["r50", ...rows(100).filter((key) => key !== "r50")]
  update(moved)
  expect(hostKeys()[51]).toBe("r50")
  expect(new Set(hostKeys()).size).toBe(100)
  update(moved.filter((key) => key !== "r51"))
  expect(hostKeys()[51]).toBe("r50")
  update(rows(100))
  expect(new Set(hostKeys()).size).toBe(100)
  expect(hostKeys()[52]).toBe("r50")
})

test("rows inserted right below the anchor leave it alone", () => {
  const { update, look, hostKeys } = setup()
  look(50, 60)
  update([...rows(51), ...rows(30, "new"), ...rows(100).slice(51)])
  expect(hostKeys()[50]).toBe("r50")
})

test("the top stays at the top when a row is added above it", () => {
  const { update, hostKeys } = setup()
  update(["new", ...rows(100)])
  expect(hostKeys()[0]).toBe("r0")
  expect(new Set(hostKeys()).size).toBe(101)
})

test("clearing a search returns to the earlier place unless another session was opened", () => {
  for (const opened of [undefined, "r90"]) {
    const { update, look, hostKeys } = setup()
    update(undefined, { active: "r3" })
    elapse()
    update()
    look(40, 50)
    expect(update(["r7", "r9"], { filter: "x", match: "r7" })).toBe(0)
    look(0, 2)
    const place = hostKeys()[0]
    elapse()
    const index = update(rows(100), { filter: "", match: undefined, active: opened ?? "r3" })
    expect(hostKeys()[40]).toBe(place)
    expect(index).toBe(opened ? 90 : undefined)
  }
})

test("an emptied or removed list comes back where it was", () => {
  const { scroll, update, look } = setup()
  look(40, 50)
  update([], { filter: "none" })
  expect(update(rows(100), { filter: "" })).toBe(49)
  elapse()
  update()
  look(60, 70)
  scroll.detach()
  expect(update()).toBe(69)
  // Desktop still remembers an index that was never cleared.
  scroll.detach()
  expect(update()).toBeUndefined()
  elapse()
  expect(update()).toBeGreaterThan(0)
})

test("a session missing from the list is revealed once it loads, not when its folder opens", () => {
  const { update } = setup()
  expect(update(undefined, { active: "late" })).toBeUndefined()
  expect(update([...rows(100), "late"])).toBe(100)
  elapse()
  expect(update(undefined, { active: "folded", known: () => true })).toBeUndefined()
  expect(update([...rows(100), "folded"])).toBeUndefined()
})

test("settled rows exclude the ones that moved", () => {
  const order = (keys) => new Map(keys.map((key, i) => [key, i]))
  const kept = (before, after) => [...settled(before, order(after))].sort()
  expect(kept(["a", "b", "c"], ["a", "x", "b", "c"])).toEqual(["a", "b", "c"])
  expect(kept(["a", "b", "c"], ["b", "c", "a"])).toEqual(["b", "c"])
  expect(kept(["a", "b", "c"], ["c", "a", "b"])).toEqual(["a", "b"])
  expect(kept(["a"], ["b"])).toEqual([])
})
