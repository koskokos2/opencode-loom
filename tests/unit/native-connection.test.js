import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, host, loadGui, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

const pr = {
  repo: "example/demo",
  number: 17,
  headSha: "a".repeat(40),
  viewer: "viewer",
  title: "Change",
  state: "OPEN",
}
/** A window that can work with another server while the local one stays connected, or restarts. */
function window() {
  const app = host({ routed: { id: "one", serverId: "local", directory: "/work" } })
  let server = "local"
  Object.assign(app.ctx, { FocusChanged: signal() })
  app.ctx.services.Servers.Current = () => server
  return {
    ...app,
    /** @param {boolean} connected Whether the other server can be reached. */
    leave(connected) {
      server = "remote"
      app.ctx.services.Server.Connected.Fire(connected)
    },
    back() {
      server = "local"
      app.ctx.services.Server.Connected.Fire(true)
    },
    restart: () => app.emit("server.connected"),
  }
}
function lists(app) {
  const calls = []
  const rpc = asDesktop(async (method) => {
    calls.push(method)
    if (method === "githubPullRequestList") return { status: "ok", prs: [], requested: [] }
    return { status: "ok", tickets: [], pr }
  })
  const data = { rpc, groups: () => ({ groups: [] }), refreshBranches() {} }
  return { calls, data, records: loadGui("pr-data.js").createPrData(app.ctx, data, () => false) }
}

test("working with another server keeps the pull request lists and unconfirmed merges", async () => {
  const app = window()
  const { calls, records } = lists(app)
  await records.readLists()
  records.merges.record(pr, "queued")
  calls.length = 0
  for (const connected of [true, false]) {
    app.leave(connected)
    expect(records.snapshot().lists?.status).toBe("ok")
    expect(records.snapshot().listError).toBe("")
    expect(records.merges.find(pr)?.state).toBe("queued")
    app.back()
  }
  await records.readLists()
  expect(calls).toEqual([])
})

test("an open dashboard reads its lists again when the local server restarts, wherever the window is", async () => {
  const app = window()
  const { calls, data, records } = lists(app)
  Object.assign(app.ctx.services.Layout, { PanelState: () => "visible" })
  const { dashboardState } = loadGui("pr-dashboard.js")
  records.enabled.Set({ shown: false })
  const state = dashboardState(app.ctx, data, {}, records, { load: async () => {}, poll() {}, leavePreview() {} })
  await state.focus()
  await timers.settle()
  for (const away of [false, true]) {
    if (away) app.leave(true)
    await timers.settle()
    calls.length = 0
    app.restart()
    // No timer runs here, since the next poll would read the lists too.
    await Bun.sleep(0)
    expect(calls).toContain("githubPullRequestList")
    expect(records.snapshot().lists?.status).toBe("ok")
  }
})

test("an agent's pull request is still suggested after working elsewhere, and one missed in a restart turns up", async () => {
  const app = window()
  const offer = { repo: "example/demo", number: 17, at: 900, auto: true }
  let saved = [offer]
  let reads = 0
  let pill
  app.ctx.AddComposerPill = (options) => (pill = options)
  app.ctx.services.Tabs.List = () => [{ sessionId: "one", server: "local" }]
  const rpc = asDesktop(async () => (reads++, { prs: { one: saved } }))
  const { agentPrs } = loadGui("agent-prs.js")
  app.ctx.services.Store.Value("agentPrs", {}).Set({ mode: "suggest" })
  agentPrs(app.ctx, rpc)
  await timers.settle()
  const label = () => pill.show({ sessionId: "one" })?.label
  expect(label()).toBe("PR #17")
  app.leave(false)
  expect(label()).toBe("PR #17")
  expect(reads).toBe(1)
  saved = [offer, { ...offer, number: 18 }]
  app.restart()
  await timers.settle()
  expect(label()).toBe("2 PRs")
})

/** What a caller of `onLocalConnection` hears. */
function follow() {
  const app = window()
  const heard = []
  loadGui("server-events.js").onLocalConnection(app.ctx, (connected) => heard.push(connected ? "back" : "gone"))
  const { Connected } = app.ctx.services.Server
  return { ...app, heard, drop: () => Connected.Fire(false), answer: () => Connected.Fire(true) }
}

test("a drop that ends without a new stream goes unreported", async () => {
  const { heard, drop, answer } = follow()
  for (let i = 0; i < 3; i++) {
    drop()
    answer()
  }
  await timers.settle()
  expect(heard).toEqual([])
})

test("one failed request isn't a drop while the server answers, but a server that stops later is", async () => {
  const { heard, drop, answer, state } = follow()
  drop()
  state.answers = true
  await timers.settle()
  expect(heard).toEqual([])
  answer()
  await timers.settle()
  expect(timers.waiting.size).toBe(0)

  drop()
  state.answers = true
  await timers.settle()
  state.answers = false
  await timers.settle()
  expect(heard).toEqual(["gone"])
})

test("a connection that returns while the server is asked goes unreported", async () => {
  const app = follow()
  let refuse
  app.ctx.services.Server = Object.defineProperty(app.ctx.services.Server, "RequestAsync", {
    value: asDesktop(() => new Promise((resolve) => (refuse = () => resolve({ ok: false })))),
  })
  app.drop()
  timers.step()
  app.answer()
  refuse()
  await timers.settle()
  expect(app.heard).toEqual([])
})

test("a drop that lasts is reported once, and so is its end without a new stream", async () => {
  const { heard, drop, answer } = follow()
  drop()
  drop()
  await timers.settle()
  drop()
  await timers.settle()
  expect(heard).toEqual(["gone"])
  answer()
  answer()
  await timers.settle()
  expect(heard).toEqual(["gone", "back"])
  answer()
  await timers.settle()
  expect(heard).toHaveLength(2)
})

test("a restart is reported once, whichever signal comes first and however long it takes", async () => {
  for (const lasts of [false, true])
    for (const order of [
      ["answer", "restart"],
      ["restart", "answer"],
    ]) {
      const app = follow()
      app.drop()
      if (lasts) await timers.settle()
      for (const step of order) app[step]()
      await timers.settle()
      expect(app.heard).toEqual(["gone", "back"])
    }
})

test("a server that drops again while coming back stays gone", async () => {
  const { heard, drop, answer } = follow()
  drop()
  await timers.settle()
  answer()
  drop()
  await timers.settle()
  expect(heard).toEqual(["gone"])
})

test("a restart is reported while the window works with another server, whose own drops aren't", async () => {
  const app = follow()
  app.leave(true)
  app.leave(false)
  await timers.settle()
  expect(app.heard).toEqual([])
  app.restart()
  expect(app.heard).toEqual(["gone", "back"])
  app.back()
  await timers.settle()
  expect(app.heard).toHaveLength(2)
})

test("moving to another server while the local one is down still reports one return", async () => {
  // Left before the drop was reported.
  const early = follow()
  early.drop()
  early.leave(true)
  await timers.settle()
  expect(early.heard).toEqual([])
  early.restart()
  expect(early.heard).toEqual(["gone", "back"])
  // Left after it, with the new stream opening meanwhile, or with none.
  for (const restarted of [true, false]) {
    const late = follow()
    late.drop()
    await timers.settle()
    late.leave(true)
    await timers.settle()
    expect(late.heard).toEqual(["gone"])
    if (restarted) late.restart()
    late.back()
    await timers.settle()
    expect(late.heard).toEqual(["gone", "back"])
  }
})

test("any event from the local server ends a drop while the window works with another one", async () => {
  for (const event of ["session.execution.", "session.tool.called", "rpc.opencode-worktree-sidebar."]) {
    const app = follow()
    app.emit(event)
    app.drop()
    await timers.settle()
    app.leave(true)
    await timers.settle()
    expect(app.heard).toEqual(["gone"])
    app.emit(event)
    app.emit(event)
    await timers.settle()
    expect(app.heard).toEqual(["gone", "back"])
    app.emit(event)
    app.back()
    await timers.settle()
    expect(app.heard).toHaveLength(2)
  }
  // The event can be the first of a new stream, whose own signal comes with it.
  const app = follow()
  app.drop()
  await timers.settle()
  app.leave(true)
  app.emit("session.execution.")
  app.restart()
  await timers.settle()
  expect(app.heard).toEqual(["gone", "back"])
})

test("a window that closes hears nothing more", async () => {
  const { ctx, heard, drop } = follow()
  drop()
  ctx.Disposing.Fire()
  await timers.settle()
  expect(heard).toEqual([])
})

test("a brief drop keeps the pull request lists, unconfirmed merges and suggested pull requests", async () => {
  const app = window()
  const { calls, records } = lists(app)
  let pill
  app.ctx.AddComposerPill = (options) => (pill = options)
  app.ctx.services.Tabs.List = () => [{ sessionId: "one", server: "local" }]
  app.ctx.services.Store.Value("agentPrs", {}).Set({ mode: "suggest" })
  const rpc = asDesktop(async () => ({ prs: { one: [{ repo: "example/demo", number: 17, at: 900, auto: true }] } }))
  loadGui("agent-prs.js").agentPrs(app.ctx, rpc)
  await timers.settle()
  await records.readLists()
  records.merges.record(pr, "queued")
  calls.length = 0
  app.ctx.services.Server.Connected.Fire(false)
  app.ctx.services.Server.Connected.Fire(true)
  await timers.settle()
  expect(records.snapshot().lists?.status).toBe("ok")
  expect(records.snapshot().listError).toBe("")
  expect(records.merges.find(pr)?.state).toBe("queued")
  expect(pill.show({ sessionId: "one" })?.label).toBe("PR #17")
  expect(calls).toEqual([])
})
