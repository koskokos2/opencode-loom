import { afterEach, beforeEach, expect, test } from "bun:test"
import { tabRetention } from "../../gui/tab-retention"
import { host, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

/** A window with one tab more than Loom keeps, all on the local server, beside a tab on another one. */
function open({ unknown = [], ready = true, error = "" } = {}) {
  const app = host()
  const { services } = app.ctx
  const events = new Map()
  const tabs = Array.from({ length: 46 }, (_, i) => ({
    id: `t${i}`,
    kind: "session",
    sessionId: `s${i}`,
    server: "local",
    directory: "/work",
    active: false,
  }))
  tabs.push({ id: "away", kind: "session", sessionId: "away", server: "remote", directory: "/work", active: false })
  const known = tabs.slice(0, 46).filter((tab) => !unknown.includes(tab.id))
  const rows = known.map(({ sessionId: id }) => ({
    id,
    serverId: "local",
    directory: "/work",
    status: "idle",
    updated: 1,
  }))
  const closed = []
  let current = "local"
  let text = ""
  app.ctx.AddSlot = () => {}
  services.Servers = { Current: () => current }
  services.Server.OnEvent = (name) => {
    if (!events.has(name)) events.set(name, signal())
    return events.get(name)
  }
  services.Sessions.Changed = signal()
  services.Tabs = {
    Changed: signal(),
    List: () => tabs.filter((tab) => !closed.includes(tab.id)),
    Close: (id) => closed.push(id),
  }
  services.Composer = {
    TextChanged: signal(),
    Submitted: signal(),
    Active: () => true,
    Composing: () => false,
    Directory: () => "/work",
    Text: () => text,
    IsEmpty: () => !text,
  }
  const counts = tabRetention(app.ctx, {
    index: { complete: () => false, ready: () => ready, error: () => error, list: () => rows },
    agents: { aggregate: (list) => list, running: new Map() },
    pins: { Get: () => ({ local: [], global: [] }) },
  })
  return {
    closed,
    counts,
    /** Shows a tab, as Desktop does: its server first, when that differs. */
    async show(id) {
      const tab = tabs.find((entry) => entry.id === id)
      for (const entry of tabs) entry.active = entry === tab
      text = ""
      app.state.routed = { id: tab.sessionId, serverId: tab.server, directory: tab.directory }
      if (tab.server !== current) {
        current = tab.server
        services.Server.Connected.Fire(true)
      }
      services.Sessions.RoutedChanged.Fire(app.state.routed)
      services.Tabs.Changed.Fire()
      await timers.settle()
    },
    type(value) {
      text = value
      services.Composer.TextChanged.Fire(value)
    },
    restart: () => events.get("server.connected").Fire({ type: "server.connected", data: {}, serverId: "local" }),
    drop: () => services.Server.Connected.Fire(false),
  }
}

test("a visit to another server's tab forgets neither finished tabs nor drafts", async () => {
  const { show, type, closed, counts } = open()
  await show("t0")
  type("Fix it")
  type("")
  await show("t1")
  type("Not sent yet")
  expect(closed).toEqual(["t0"])

  await show("t2")
  type("Fix it")
  type("")
  await show("away")
  expect(counts()).toMatchObject({ tabs: 45, drafts: 1, unknown: 43 })
})

test("tabs finished before a visit to another server still close after it, but not ones with a draft", async () => {
  const { show, type, closed } = open()
  await show("t1")
  type("Not sent yet")
  await show("t2")
  type("Fix it")
  type("")
  await show("away")
  expect(closed).toEqual([])
  await show("t3")
  expect(closed).toEqual(["t2"])
})

test("no tab closes for a prompt sent before the local connection was lost, seen or from another server", async () => {
  for (const away of [false, true]) {
    const { show, type, closed, drop, restart } = open()
    await show("t2")
    type("Fix it")
    type("")
    if (away) await show("away")
    else drop()
    restart()
    await show("t3")
    expect(closed).toEqual([])
  }
})

test("a session list too long to load in full still closes tabs, but never one whose session isn't known", async () => {
  const { show, type, closed } = open({ unknown: ["t0"] })
  for (const id of ["t0", "t1"]) {
    await show(id)
    type("Fix it")
    type("")
  }
  await show("t2")
  expect(closed).toEqual(["t1"])
})

test("no tab closes before the sessions load or after they fail to", async () => {
  for (const index of [{ ready: false }, { error: "Could not refresh sessions" }]) {
    const { show, type, closed } = open(index)
    await show("t0")
    type("Fix it")
    type("")
    await show("t1")
    expect(closed).toEqual([])
  }
})
