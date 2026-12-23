import { afterEach, beforeEach, expect, test } from "bun:test"
import { host } from "../support/native-host"
import { tasks } from "../support/tasks"

const { busyButtons } = await import("../../gui/busy-buttons")

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("a button dims as its work starts, then adds a spinner without changing its words", () => {
  let redraws = 0
  const buttons = busyButtons(() => redraws++)
  const draw = (busy) => buttons.button({ key: "save", text: "Save", busy }).args[0]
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
    expect(buttons.icon(props)).toMatchObject({ type: "iconButton", args: [{ disabled: true }] })
    timers.step()
    expect(buttons.icon(props)).toMatchObject({
      type: "box",
      args: [{ w: side, h: side, center: true, label: "Refresh" }, [{ type: "loader", args: [{ size: 14 }] }]],
    })
  }
})

test("an idle button of one pull request leaves the spinner of another's alone", () => {
  let redraws = 0
  const buttons = busyButtons(() => redraws++)
  const draw = () => {
    const busy = buttons.of("a/b#1").button({ key: "rerun", text: "Re-run all", busy: true }).args[0]
    const idle = buttons.of("a/b#2").button({ key: "rerun", text: "Re-run all" }).args[0]
    return [busy.key, busy.loading, idle.key, idle.loading]
  }
  draw()
  for (let i = 0; i < 3; i++) {
    timers.step()
    expect(draw()).toEqual(["rerun", true, "rerun", undefined])
  }
  expect(redraws).toBe(1)
})

test("Re-run and Fix spin only on the pull request they were pressed on", async () => {
  const { decisions } = require("../../gui/pr-decisions")
  const { handoff } = require("../../gui/pr-handoff")
  const { ctx } = host({ routed: { serverId: "local", id: "s", directory: "/w" } })
  const pull = (number) => ({
    repo: "a/b",
    url: `https://github.com/a/b/pull/${number}`,
    number,
    id: "id" + number,
    state: "OPEN",
    branch: "t",
    localBranch: "t",
    base: "main",
    headSha: "a",
    threads: [],
    merge: { canMerge: true, methods: [] },
    checkItems: [{ name: "unit", status: "fail", runId: 11 }],
  })
  const [one, two] = [pull(1), pull(2)]
  const buttons = busyButtons()
  const sending = (pr) => (pr === one ? "Re-run all" : undefined)
  const nothing = () => {}
  const reviews = decisions(ctx, nothing, nothing, {}, nothing, nothing, () => false, sending, buttons)
  const rerun = (pr) => reviews.checks(pr).at(-1).args[0]
  const drawn = () => [rerun(one).loading, rerun(two).loading]
  drawn()
  timers.step()
  expect(drawn()).toEqual([true, undefined])
  expect(drawn()).toEqual([true, undefined])

  let fail
  const data = { rpc: () => new Promise((_, reject) => (fail = reject)) }
  const agent = handoff(ctx, data, nothing, nothing, nothing, buttons)
  const fix = (pr) => agent(pr, "ci", "blocker-ci")[0].args[0]
  fix(one).onPress()
  expect([fix(one).disabled, !!fix(two).disabled]).toEqual([true, false])
  expect([agent.preparing(one), agent.preparing(two)]).toEqual(["loom-fix-blocker-ci", undefined])
  fail(new Error("offline"))
  await timers.settle()
  expect(!!fix(one).disabled).toBe(false)
})
