import { afterEach, beforeEach, expect, test } from "bun:test"
import { installRefresh } from "../../gui/git-refresh"
import { asDesktop, tasks } from "../support/tasks"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** Runs the pending timers and returns how many seconds they waited. */
const tick = async () => {
  const pending = [...timers.waiting]
  timers.step()
  await Bun.sleep(0)
  return Math.max(...pending.map((job) => job.seconds))
}
const signal = () => {
  const listeners = []
  return { Connect: (fn) => listeners.push(fn), Fire: (value) => listeners.forEach((fn) => fn(value)) }
}

/** One app run: its saved and in-memory values outlive each `start`, as they do when the plugin reloads. */
function app({ minutes = 3, folders = ["/repo"] } = {}) {
  const values = new Map([["fetch", { minutes }]])
  const value = (name, initial) => ({
    Get: () => values.get(name) ?? initial,
    Set: (next) => values.set(name, next),
    Version: () => 0,
    Changed: signal(),
  })
  const git = new Map(folders.map((path) => [path, {}]))
  const periods = []
  const batches = []
  const start = () => {
    const ctx = {
      AddSetting: () => {},
      Disposing: signal(),
      FocusChanged: signal(),
      services: {
        App: { VisibilityChanged: signal() },
        Server: { IsLive: () => true },
        Sessions: { Routed: () => undefined },
        Store: { Value: value, Memory: value },
        System: { Now: () => 100000 },
      },
    }
    const data = {
      git,
      prefs: { options: () => ({ hidden: new Set() }) },
      index: { list: () => [] },
      pollGit: () => {},
      rpc: asDesktop(async (_method, input) => {
        periods.push(input.periodMs)
        batches.push(input.directories)
      }),
    }
    installRefresh(ctx, data, async () => {})
    return ctx
  }
  return { start, git, periods, batches }
}

test("every folder is fetched, however many there are", async () => {
  const folders = Array.from({ length: 201 }, (_, i) => `/work/${i}`)
  const { start, batches } = app({ folders })
  start()
  await tick()
  await Bun.sleep(0)
  expect(batches.map((batch) => batch.length)).toEqual([100, 100, 1])
  expect(batches.flat()).toEqual(folders)
})

test("fetches 10 seconds after startup without waiting for a focus event, then every 30 seconds", async () => {
  const { start, periods } = app()
  start()
  expect(periods).toEqual([])
  expect(await tick()).toBe(10)
  expect(periods).toEqual([180000])
  await tick()
  expect(periods).toHaveLength(1)
  await tick()
  expect(periods).toEqual([180000, 180000])
})

test("a reload keeps the reported focus state", async () => {
  const { start, periods } = app()
  const first = start()
  first.FocusChanged.Fire(false)
  first.Disposing.Fire("reload")
  const second = start()
  for (let i = 0; i < 6; i++) await tick()
  expect(periods).toEqual([])
  second.FocusChanged.Fire(true)
  second.Disposing.Fire("reload")
  periods.length = 0
  start()
  await tick()
  expect(periods).toEqual([180000])
})

test("returning to the window accepts a fetch over a minute old, unless fetching is off", async () => {
  const on = app({ minutes: 10 })
  on.start().FocusChanged.Fire(true)
  expect(on.periods).toEqual([60000])
  const off = app({ minutes: 0 })
  off.start().FocusChanged.Fire(true)
  for (let i = 0; i < 3; i++) await tick()
  expect(off.periods).toEqual([])
})

test("the first fetch waits for folders to load", async () => {
  const { start, git, periods } = app({ folders: [] })
  start()
  await tick()
  expect(periods).toEqual([])
  git.set("/repo", {})
  await tick()
  expect(periods).toEqual([180000])
})

test("the server remembers fetch times when its modules load again", async () => {
  const before = await import("../../src/git/fetch.ts?before")
  const after = await import("../../src/git/fetch.ts?after")
  expect(after.fetchRepo).not.toBe(before.fetchRepo)
  before.lastFetch.set("/reloaded/.git", 1)
  expect(after.lastFetch.get("/reloaded/.git")).toBe(1)
  before.lastFetch.delete("/reloaded/.git")
})
