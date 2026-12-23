import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, find, host, loadGui, signal, tasks, words } from "../support/native-host"

const row = (number, title) => ({
  id: `pr${number}`,
  repo: "example/demo",
  number,
  title,
  url: `https://github.com/example/demo/pull/${number}`,
  state: "open",
  branch: "topic",
  updated: 500,
  review: "",
  checks: "",
})

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

/** An Inbox over the real PR lists and the real reads of the sidebar's branch PRs. */
function inboxWindow() {
  const { createInbox } = loadGui("inbox.js")
  const { createPrData } = require("../../gui/pr-data.js")
  const { branchPrs } = require("../../gui/branch-prs.js")
  const { loomRpc } = require("../../gui/rpc.js")
  const app = host()
  app.ctx.FocusChanged = signal()
  const env = { now: 100_000, gh: "ok", failing: [], reads: 0, atOnce: 0, most: 0, hold: undefined }
  app.ctx.services.System.Now = () => env.now
  async function list(only) {
    env.reads++
    env.most = Math.max(env.most, ++env.atOnce)
    await env.hold
    env.atOnce--
    if (env.gh !== "ok") return { status: env.gh, prs: [] }
    if (env.failing.includes(only)) return { status: "error", prs: [], message: "HTTP 502\ndetails" }
    const mine = { ...row(1, "My change"), checks: "FAILURE" }
    return only === "mine" ? { status: "ok", prs: [mine] } : { status: "ok", prs: [], requested: [row(2, "Review me")] }
  }
  const transport = {
    RpcAsync: asDesktop(async (_, method, { only }) => {
      if (method === "githubPullRequestList") return { ok: true, json: { output: await list(only) } }
      const extra = method === "githubPullRequestStatuses" ? { statuses: {} } : { prs: {} }
      return { ok: true, json: { output: { status: env.gh, ...extra } } }
    }),
  }
  const rpc = loomRpc(transport, () => env.now)
  const git = new Map([["/work", { directory: "/work", branch: "main" }]])
  let generation = 0
  const branches = branchPrs(
    rpc,
    git,
    [],
    () => generation++,
    () => env.now,
  )
  const data = {
    groups: () => ({ groups: [{ path: "/work", name: "work", items: [] }], pinned: [] }),
    index: { list: () => [] },
    prefs: { options: () => ({ hidden: new Set() }) },
    unread: () => new Set(),
    git,
    prs: branches.byPath,
    agents: { conflicts: () => [], children: new Map() },
    generation: () => generation,
    onBranchPrs: branches.onBranchPrs,
    refreshBranches: () => branches.refresh(true),
    rpc,
  }
  const records = createPrData(app.ctx, data, () => false)
  const reader = { comments: { label: () => "" } }
  const inbox = createInbox(app.ctx, data, { git: { failures: new Map() } }, { records, reader }, () => {})
  return {
    ...app,
    env,
    inbox,
    records,
    text: () => words(inbox.render()).join("\n"),
    button: (name) => find(inbox.render(), name),
    /** The sidebar asks for its branches' PRs, as after a Git refresh at least a minute later. */
    branches: async () => {
      env.now += 60_000
      branches.refresh()
      await timers.settle()
    },
    reconnect: async () => {
      app.emit("server.connected")
      await timers.settle()
    },
    open: async () => {
      inbox.start()
      await timers.settle()
    },
  }
}

test("review requests count after launch without opening the Inbox", async () => {
  const { env, inbox, branches, text } = inboxWindow()
  await timers.settle()
  expect(env.reads).toBe(0)
  await branches()
  expect(inbox.count()).toBe(2)
  expect(inbox.empty()).toBe(false)
  expect(text()).toContain("Review me")
  for (let i = 0; i < 4; i++) {
    await branches()
    text()
  }
  expect(env.reads).toBe(2)
})

test("the lists aren't read while gh is signed out, and are once after signing in", async () => {
  const { env, inbox, branches, reconnect } = inboxWindow()
  for (const gh of ["logged-out", "missing"]) {
    env.gh = gh
    await branches()
    await reconnect()
    await branches()
  }
  expect(env.reads).toBe(0)
  env.gh = "ok"
  await branches()
  await branches()
  expect(env.reads).toBe(2)
  expect(inbox.count()).toBe(2)
})

test("the window in use reads the lists again every five minutes, also after a failed read", async () => {
  const { ctx, env, inbox, branches } = inboxWindow()
  env.failing = ["mine", "requested"]
  for (let i = 0; i < 5; i++) await branches()
  expect([inbox.count(), env.reads]).toEqual([0, 2])
  env.failing = []
  await branches()
  expect([inbox.count(), env.reads]).toEqual([2, 4])

  ctx.FocusChanged.Fire(false)
  for (let i = 0; i < 20; i++) await branches()
  expect(env.reads).toBe(4)
  ctx.FocusChanged.Fire(true)
  await branches()
  expect(env.reads).toBe(6)
})

test("opening Sessions reads lists older than three minutes, unless gh is signed out or the server is gone", async () => {
  const window = inboxWindow()
  const { env, state, records, branches } = window
  const opened = async (later) => {
    env.now += later
    records.opened()
    await timers.settle()
    return env.reads
  }
  expect(await opened(600_000)).toBe(0)
  await branches()
  expect(await opened(179_000)).toBe(2)
  expect(await opened(1_000)).toBe(4)
  env.failing = ["mine", "requested"]
  expect(await opened(180_000)).toBe(6)
  expect(await opened(1_000)).toBe(6)
  state.live = false
  expect(await opened(180_000)).toBe(6)
  state.live = true
  env.gh = "logged-out"
  expect(await opened(0)).toBe(8)
  expect(await opened(180_000)).toBe(8)
})

test("a reconnect while gh is signed out doesn't make the Inbox look clear", async () => {
  const window = inboxWindow()
  const { env, state, ctx, text, branches } = window
  env.gh = "logged-out"
  await window.open()
  ctx.services.Server.RequestAsync = async () => ({ ok: false, status: 0, text: "" })
  ctx.services.Server.Connected.Fire((state.live = false))
  await timers.settle()
  expect(text()).toContain("Disconnected from the Loom server.")
  state.live = true
  await window.reconnect()
  await branches()
  expect(text()).toContain("Sign in to the GitHub CLI")
  expect(text()).not.toContain("Nothing needs your attention.")
  env.gh = "ok"
  await branches()
  expect(text()).toContain("Review me")
  expect(text()).not.toContain("Sign in")
})

test("an open Inbox and the background share one read", async () => {
  const { env, inbox, branches } = inboxWindow()
  const reply = Promise.withResolvers()
  env.hold = reply.promise
  inbox.start()
  await branches()
  inbox.start()
  expect(env.reads).toBe(2)
  reply.resolve()
  await timers.settle()
  await branches()
  expect([env.reads, env.most]).toEqual([2, 2])
})

test("pull requests come back after a reconnect, and one that keeps dropping waits a minute between reads", async () => {
  const window = inboxWindow()
  const { env, inbox, branches } = window
  await branches()
  window.emit("server.connected")
  expect(window.text()).toContain("Loading pull requests")
  await timers.settle()
  expect([inbox.count(), env.reads]).toEqual([2, 4])

  env.now += 10_000
  window.emit("server.connected")
  window.emit("server.connected")
  const later = [...timers.waiting].filter((job) => job.seconds === 50)
  expect(later).toHaveLength(1)
  expect(env.reads).toBe(4)
  expect(window.text()).toContain("Loading pull requests")
  env.now += 50_000
  void timers.start(later[0])
  await timers.settle()
  expect([inbox.count(), env.reads]).toEqual([2, 6])
})

test("an Inbox that couldn't read GitHub says so, and Retry reads again", async () => {
  const { env, open, text, button } = inboxWindow()
  env.failing = ["mine", "requested"]
  const reply = Promise.withResolvers()
  env.hold = reply.promise
  const opened = open()
  expect(text()).toContain("Loading pull requests")
  expect(text()).not.toContain("Nothing needs your attention.")
  reply.resolve()
  await opened
  expect(text()).toContain("HTTP 502")
  expect(text()).not.toContain("details")
  expect(text()).not.toContain("Nothing needs your attention.")

  env.failing = ["requested"]
  button("loom-inbox-retry").onPress()
  await timers.settle()
  expect(text()).toContain("My change")
  expect(text()).toContain("Could not refresh review requests. HTTP 502")

  env.failing = []
  button("loom-inbox-retry").onPress()
  expect(text()).toContain("My change")
  expect(text()).not.toContain("Loading pull requests")
  await timers.settle()
  expect(text()).toContain("Review me")
  expect(button("loom-inbox-status")).toBeUndefined()
})

test("a signed-out gh is said, while a computer without gh has nothing to miss", async () => {
  const window = inboxWindow()
  window.env.gh = "logged-out"
  await window.open()
  expect(window.text()).toContain("Sign in to the GitHub CLI")
  window.button("loom-inbox-sessions").onPress()
  expect(window.button("loom-inbox-status")).toBeUndefined()

  const without = inboxWindow()
  without.env.gh = "missing"
  await without.open()
  expect(without.text()).toContain("Nothing needs your attention.")
})

test("Retry over listed pull requests keeps the error and spins until the answer, also when it fails again", async () => {
  const { env, records, open, text, button } = inboxWindow()
  await open()
  env.failing = ["mine", "requested"]
  await records.readLists(true)
  expect(text()).toContain("HTTP 502")
  for (const failing of [env.failing, []]) {
    env.failing = failing
    const reply = Promise.withResolvers()
    env.hold = reply.promise
    button("loom-inbox-retry").onPress()
    expect(text()).toContain("HTTP 502")
    expect(button("loom-inbox-retry").disabled).toBe(true)
    timers.step()
    expect(button("loom-inbox-retry").loading).toBe(true)
    reply.resolve()
    await timers.settle()
    if (failing.length) {
      expect(text()).toContain("HTTP 502")
      expect(button("loom-inbox-retry").disabled).toBeFalsy()
    } else expect(button("loom-inbox-status")).toBeUndefined()
  }
})

test("the Inbox line is as high with Retry as without", async () => {
  const { env, records, open, button } = inboxWindow()
  env.failing = ["mine", "requested"]
  await open()
  const { minH } = button("loom-inbox-status")
  expect(minH).toBeGreaterThan(0)
  const reply = Promise.withResolvers()
  env.hold = reply.promise
  void records.readLists()
  expect(button("loom-inbox-retry")).toBeUndefined()
  expect(button("loom-inbox-status").minH).toBe(minH)
  reply.resolve()
  await timers.settle()
})
