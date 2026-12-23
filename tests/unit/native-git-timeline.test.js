import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, flatten, host, loadGui, tasks } from "../support/native-host"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("collapsing an entry keeps the list's place, and a new filter or search starts at the top", async () => {
  const app = host()
  const entries = Array.from({ length: 40 }, (_, at) => ({
    at,
    action: "commit",
    ok: true,
    subject: `Change ${at}`,
    from: "main",
    to: "main",
    before: "",
    after: "a".repeat(40),
    backup: "b".repeat(40),
    available: true,
  }))
  const editors = []
  const { CreateEditor } = app.ctx
  app.ctx.CreateEditor = () => {
    editors.push(CreateEditor())
    return editors.at(-1)
  }
  app.ctx.services.Theme = { Resolve: () => "#000000" }
  const { installTimeline } = loadGui("git-timeline.js")
  const open = installTimeline(app.ctx, { rpc: async () => ({ entries }) }, {}, () => {})
  open("/work")
  await timers.settle()
  const render = () => app.dialogs.get("git-activity").render()
  const list = () => flatten(render()).find((node) => node.type === "virtualList").args[0]

  const { key } = list()
  // Desktop scrolls to every new index it's given.
  expect(list().scrollToIndex).toBeUndefined()
  find(render(), "loom-log-entry-30").onPress()
  expect(list()).toMatchObject({ key, scrollToIndex: 30 })
  find(render(), "loom-log-entry-30").onPress()
  expect(list().key).toBe(key)
  expect(list().scrollToIndex).toBeUndefined()

  // Another key makes it a new list, which starts at the top.
  find(render(), "loom-log-1").onPress()
  const backups = list().key
  expect(backups).not.toBe(key)
  editors[0].SetText("change 1")
  expect(list().key).not.toBe(backups)
  expect(list().scrollToIndex).toBeUndefined()
})
