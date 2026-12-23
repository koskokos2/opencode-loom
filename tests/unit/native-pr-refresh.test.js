import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { tasks } from "../support/tasks"

mock.module("@opencode/ui", () => ({}))
const { visibleRefresh } = require("../../gui/pr-refresh")
const { dashboardState } = require("../../gui/pr-dashboard")

const signal = () => {
  const listeners = []
  return {
    Connect: (fn) => listeners.push(fn),
    Version: () => 0,
    Fire: (...args) => listeners.forEach((fn) => fn(...args)),
  }
}
const ref = { repo: "example/demo", number: 17 }
let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())
function host() {
  const env = { now: 100000 }
  const ctx = {
    id: "loom",
    CreateSignal: signal,
    CreateEditor: () => ({ Text: () => "", SetText() {}, Changed: signal(), KeyPressed: signal() }),
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Sessions: { Routed: () => ({ id: "one", serverId: "local" }), RoutedChanged: signal() },
      Layout: { PanelState: () => "visible", StoredPanels: () => ["loom:pr/example/demo/17"] },
      Server: { Connected: signal(), OnEvent: signal },
      Servers: { Current: () => "local" },
      System: { Now: () => env.now },
      Menu: {},
      Store: { Value: (_, value) => ({ Version: () => 0, Get: () => value, Set() {}, Changed: signal() }) },
    },
  }
  return { env, ctx }
}

test("an open PR is polled while the window has focus, and caught up on return", () => {
  const { env, ctx } = host()
  const pages = new Map([["example/demo#17", { at: env.now, pr: { state: "OPEN" } }]])
  let loads = 0
  const refresh = visibleRefresh(
    ctx,
    pages,
    () => ref,
    () => loads++,
  )
  refresh.schedule()
  timers.step()
  timers.step()
  expect(loads).toBe(2)
  ctx.FocusChanged.Fire(false)
  expect(timers.waiting.size).toBe(0)
  refresh.schedule()
  expect(timers.waiting.size).toBe(0)
  ctx.FocusChanged.Fire(true)
  expect(loads).toBe(2)
  ctx.FocusChanged.Fire(false)
  env.now += 20000
  ctx.FocusChanged.Fire(true)
  expect(loads).toBe(3)
  expect(timers.waiting.size).toBe(1)
})

test("a merged or closed PR stops being polled once read, and is checked again on return", () => {
  const { env, ctx } = host()
  const page = { at: env.now, pr: { state: "OPEN" } }
  let loads = 0
  const refresh = visibleRefresh(
    ctx,
    new Map([["example/demo#17", page]]),
    () => ref,
    () => {
      loads++
      page.pr = { state: "MERGED" }
    },
  )
  refresh.now()
  timers.step()
  timers.step()
  expect(loads).toBe(1)
  env.now += 20000
  ctx.FocusChanged.Fire(true)
  expect(loads).toBe(2)
})

test("the dashboard reads its lists and selected PR only while the window has focus", async () => {
  const { ctx } = host()
  const calls = []
  const records = {
    enabled: { Get: () => ({ shown: false }), Changed: signal() },
    readLists: () => calls.push("lists"),
    readSprint: () => calls.push("sprint"),
  }
  const reader = {
    load: async () => calls.push("load"),
    poll: () => calls.push("poll"),
    revisit: () => calls.push("revisit"),
    leavePreview() {},
  }
  const state = dashboardState(ctx, { rpc: async () => ({}), refreshBranches() {} }, {}, records, reader)
  await state.focus()
  state.preview(ref)
  calls.length = 0
  timers.step()
  expect(calls).toEqual(["lists", "poll"])
  ctx.FocusChanged.Fire(false)
  expect(timers.waiting.size).toBe(0)
  calls.length = 0
  ctx.FocusChanged.Fire(true)
  expect(calls).toEqual(["lists", "revisit"])
  expect(timers.waiting.size).toBe(1)
})

test("a list keeps the place you scroll to while it loads, but not one that arriving rows push it to", async () => {
  const { ctx } = host()
  const records = {
    enabled: { Get: () => ({ shown: false }), Changed: signal() },
    readLists() {},
    readSprint() {},
  }
  const state = dashboardState(ctx, { rpc: async () => ({}) }, {}, records, { poll() {}, leavePreview() {} })
  await state.focus()
  Object.assign(state.get(), { top: 900, anchor: "saved" })
  const place = () => [state.get().top, state.get().anchor]
  const loading = state.listKey() + ":loading"
  const rows = (...keys) => keys.map((key) => ({ key }))
  const seen = (first, anchor, list) => state.scroll(loading, { first }, list, anchor)
  const moved = (y, list) => state.scroll(loading, { y }, list)
  const few = rows("a", "b")
  seen(0, "b", few)
  moved(0, few)
  // Rows arrive above the first one, and Desktop then corrects their estimated heights.
  const more = rows("x", "y", "a", "b", "c", "d")
  seen(2, "c", more)
  moved(138, more)
  moved(154, more)
  // The first row leaves the list, so another takes its place.
  const fewer = rows("x", "y", "b", "c", "d")
  seen(2, "c", fewer)
  moved(150, fewer)
  expect(place()).toEqual([900, "saved"])
  seen(3, "d", fewer)
  moved(240, fewer)
  expect(place()).toEqual([240, "d"])
  seen(0, "b", fewer)
  moved(0, fewer)
  expect(place()).toEqual([0, "b"])
})
