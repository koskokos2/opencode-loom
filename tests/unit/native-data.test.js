import { afterEach, expect, test } from "bun:test"
import { sessionIndex } from "../../gui/sessions"
import { createPrData } from "../../gui/pr-data"
import { createDraftOpener, decode } from "../../gui/draft-model"
import { decodeStore } from "../../gui/stores"
import { branchPrs } from "../../gui/branch-prs"
import { searchHistory } from "../../gui/search-history"
import { installRefresh } from "../../gui/git-refresh"
import { installPanelHistory, panelRoute } from "../../gui/panel-history"
import { panelViews } from "../../gui/pr-views"
import { conversations } from "../../gui/pr-conversations"
import { asDesktop, tasks } from "../support/tasks"

let timers
afterEach(() => timers?.restore())

function signal() {
  const callbacks = []
  return {
    Connect: (cb) => callbacks.push(cb),
    Fire: (value) => callbacks.forEach((cb) => cb(value)),
    Version: () => 0,
  }
}

function fixture() {
  timers = tasks()
  const jobs = timers.waiting
  const tick = async () => {
    timers.step()
    await Bun.sleep(0)
  }
  const events = new Map()
  const ctx = {
    CreateSignal: signal,
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      App: { VisibilityChanged: signal() },
      Servers: { Current: () => "local" },
      Server: {
        Connected: signal(),
        IsLive: () => true,
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          if (!events.has(name)) events.set(name, signal())
          return events.get(name)
        },
      },
      Sessions: { List: () => [], Routed: () => undefined },
      System: { Now: () => 100000 },
      Store: {
        Value: (_name, value) => {
          const Changed = signal()
          let version = 0
          return {
            Version: () => version,
            Get: () => value,
            Changed,
            Set: (next) => {
              value = next
              version++
              Changed.Fire()
            },
          }
        },
      },
    },
  }
  ctx.services.Store.Memory = ctx.services.Store.Value
  return { ctx, jobs, tick, events }
}
test("local Git checks start without a focus event, continue in an unfocused window and rearm without cancelling the running task", async () => {
  const { ctx, tick, jobs } = fixture()
  ctx.AddSetting = () => {}
  ctx.services.Sessions.Routed = () => ({ serverId: "local", directory: "/repo" })
  const delay = globalThis.task.delay
  const cancelled = []
  globalThis.task.delay = (seconds, fn) => {
    const handle = delay(seconds, fn)
    return {
      cancel: () => {
        cancelled.push(fn)
        handle.cancel()
      },
    }
  }
  const polls = []
  const background = []
  installRefresh(
    ctx,
    {
      git: new Map([["/repo", {}]]),
      prefs: { options: () => ({ hidden: new Set() }) },
      index: { list: () => [] },
      pollGit: (paths) => polls.push(paths),
      rpc: async (method) => background.push(method),
    },
    async () => background.push("health"),
  )
  ctx.FocusChanged.Fire(false)
  for (let i = 0; i < 6; i++) await tick()
  expect(polls).toEqual([["/repo"], ["/repo"], ["/repo"], ["/repo"], ["/repo"], undefined])
  expect(background).toEqual([])
  expect(cancelled).toHaveLength(0)
  ctx.FocusChanged.Fire(false)
  expect(jobs.size).toBe(1)
  ctx.services.App.VisibilityChanged.Fire(false)
  expect(jobs.size).toBe(0)
  ctx.services.App.VisibilityChanged.Fire(true)
  expect(jobs.size).toBe(1)
  expect(background).toEqual([])
  ctx.FocusChanged.Fire(true)
  expect(jobs.size).toBe(1)
  expect(background).toEqual(["gitFetch", "health"])
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("Git maintenance pauses while hidden, skips hidden folders and honors disabled fetch", async () => {
  const { ctx, tick, jobs } = fixture()
  const store = ctx.services.Store.Value("fetch", { minutes: 3 })
  ctx.services.Store.Value = () => store
  ctx.AddSetting = () => {}
  ctx.services.Sessions.Routed = () => ({ serverId: "local", directory: "/repo" })
  const requests = []
  const polls = []
  installRefresh(
    ctx,
    {
      git: new Map([
        ["/repo", {}],
        ["/hidden", {}],
      ]),
      prefs: { options: () => ({ hidden: new Set(["/hidden"]) }) },
      index: { list: () => [{ directory: "/other", busy: true }] },
      rpc: async (method, input) => requests.push({ method, input }),
      pollGit: (paths) => polls.push(paths),
    },
    async () => {},
  )
  expect(jobs.size).toBe(1)
  ctx.FocusChanged.Fire(true)
  expect(jobs.size).toBe(1)
  await tick()
  expect(requests).toEqual([{ method: "gitFetch", input: { directories: ["/repo"], periodMs: 60000 } }])
  expect(polls).toEqual([["/repo"]])
  await tick()
  expect(polls[1]).toEqual(["/other", "/repo"])
  ctx.FocusChanged.Fire(false)
  ctx.services.App.VisibilityChanged.Fire(false)
  expect(jobs.size).toBe(0)
  store.Set({ minutes: 0 })
  ctx.FocusChanged.Fire(true)
  for (let i = 0; i < 4; i++) await tick()
  expect(polls[5]).toBeUndefined()
  expect(requests).toHaveLength(1)
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("branch PRs discard late checkouts, keep results through a failed refresh and stop after disposal", async () => {
  const { jobs, tick } = fixture()
  const git = new Map([["/work", { directory: "/work", branch: "a" }]])
  const first = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const results = [
    first.promise,
    { status: "ok", prs: { "/work": { number: 17, branch: "b" } } },
    { status: "error" },
    pending.promise,
  ]
  let updates = 0
  const prs = branchPrs(
    () => results.shift(),
    git,
    [{ directory: "/work", branch: "a", number: 7 }],
    () => updates++,
    () => 1000,
  )
  expect(prs.byPath.get("/work").number).toBe(7)
  prs.refresh()
  await tick()
  git.get("/work").branch = "b"
  prs.refresh()
  prs.refresh()
  expect(prs.snapshot()).toEqual([])
  first.resolve({ status: "ok", prs: { "/work": { number: 8, branch: "a" } } })
  await tick()
  expect(updates).toBe(0)
  expect(jobs.size).toBe(1)
  await tick()
  expect(prs.snapshot()).toEqual([{ directory: "/work", branch: "b", number: 17 }])
  prs.refresh()
  expect(jobs.size).toBe(0)
  prs.refresh(true)
  await tick()
  expect(prs.byPath.get("/work").number).toBe(17)
  prs.refresh(true)
  await tick()
  prs.dispose()
  pending.resolve({ status: "ok", prs: {} })
  await tick()
  expect(updates).toBe(1)
  expect(jobs.size).toBe(0)
})

test("branch lookups batch 100 paths and pause on logout until a manual refresh", async () => {
  const { tick } = fixture()
  const git = new Map(Array.from({ length: 102 }, (_, i) => ["/" + i, { directory: "/" + i, branch: "feature" }]))
  const counts = []
  let status = "logged-out"
  const prs = branchPrs(
    (_, { folders }) => {
      counts.push(folders.length)
      return { status, prs: {} }
    },
    git,
    [{ directory: "/0", branch: "feature", number: 17 }],
    () => {},
    () => 1000,
  )
  prs.refresh()
  await tick()
  expect(prs.snapshot()).toEqual([])
  status = "ok"
  git.delete("/1")
  prs.refresh()
  await tick()
  expect(counts).toEqual([100])
  prs.refresh(true)
  await tick()
  expect(counts).toEqual([100, 100, 1])
})

test("sidebar recalls the last 100 distinct searches and cancels expired clears on changes, keep and disposal", async () => {
  const { ctx, tick, jobs } = fixture()
  let text = ""
  let focused = false
  let value = { queries: [] }
  let version = 0
  ctx.services.Store.Value = () => ({
    Get: () => value,
    Set: (v) => {
      value = v
      version++
    },
    Version: () => version,
    Changed: signal(),
  })
  const editor = {
    Changed: signal(),
    Focused: () => focused,
    Text: () => text,
    SetText: (v) => {
      text = v
      editor.Changed.Fire()
    },
    SelectAll: () => {},
  }
  const clear = { Get: () => ({ after: "10s" }), Changed: signal() }
  const history = searchHistory(ctx, editor, { prefs: { clear } })
  for (let i = 0; i < 102; i++) {
    editor.SetText("item " + i)
    history.opened()
  }
  expect(value.queries).toHaveLength(100)
  expect(value.queries.at(-1)).toBe("item 2")
  expect(jobs.size).toBe(1)
  focused = true
  await tick()
  expect(text).toBe("item 101")
  expect(jobs.size).toBe(1)
  focused = false
  await tick()
  expect(text).toBe("")
  history.recall()
  expect(text).toBe("item 101")
  history.recall()
  expect(text).toBe("item 100")
  history.recall(-1)
  expect(text).toBe("item 101")
  history.opened()
  history.opened(true)
  await tick()
  expect(text).toBe("item 101")
  expect(value.queries[1]).toBe("item 100")
  history.opened()
  editor.SetText("new")
  await tick()
  expect(text).toBe("new")
  history.opened()
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("remembered choices ignore deleted aliases and disconnected providers", () => {
  const alias = { id: "review", providerID: "local", modelID: "a", variant: "high" }
  const models = [{ providerId: "local", modelId: "a" }]
  expect(decode("alias:review", [alias], models)).toBe(alias)
  expect(decode("alias:review", [], models)).toBeUndefined()
  expect(decode("alias:review", [alias], [{ providerId: "other", modelId: "a" }])).toBeUndefined()
  expect(decode("picker", [], [])).toBe("picker")
  expect(decode("default", [], [])).toBe("default")
})

test("draft model selection requires the exact active tab and survives a delayed catalog", async () => {
  const { ctx, jobs, tick } = fixture()
  const alias = { providerID: "local", modelID: "a", variant: "high" }
  const tab = { id: "new", server: "local", directory: "/work", kind: "draft", active: true }
  const models = []
  const changes = []
  const commands = []
  const errors = []
  let model
  Object.assign(ctx.services, {
    Tabs: { Open: () => "new", List: () => [tab] },
    Composer: {
      Active: () => true,
      Directory: () => "/work",
      Model: () => model,
      SetModel: (providerId, modelId, variant) => {
        model = { providerId, modelId, variant }
        changes.push(model)
      },
    },
    Commands: { Run: (id) => commands.push(id) },
    Toast: { Error: (message) => errors.push(message) },
    Models: { List: () => models },
  })
  const open = createDraftOpener(ctx)
  open("/work", alias)
  await tick()
  expect(changes).toHaveLength(0)
  models.push({ providerId: "local", modelId: "a" })
  tab.id = "another"
  await tick()
  expect(jobs.size).toBe(0)
  expect(changes).toHaveLength(0)
  tab.id = "new"
  open("/work", alias)
  await tick()
  await tick()
  expect(changes).toEqual([{ providerId: "local", modelId: "a", variant: "high" }])
  expect(jobs.size).toBe(0)
  open("/work", "picker")
  await tick()
  expect(commands).toEqual(["model"])
  ctx.services.Commands.Run = () => false
  open("/work", "picker")
  await tick()
  expect(errors).toEqual(["The model picker is unavailable."])
  open("/work", "picker")
  tab.id = "different"
  await tick()
  expect(errors).toHaveLength(1)
  open("/work", alias)
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("malformed legacy fields leave valid siblings intact without modifying stored values", () => {
  const pins = { local: ["kept", null], global: 42 }
  expect(decodeStore("pins", { local: [], global: [] }, pins)).toEqual({ local: ["kept"], global: [] })
  expect(pins).toEqual({ local: ["kept", null], global: 42 })
  const defaults = { git: [], projects: [], sessions: [], prs: [] }
  const project = { id: "one", name: "One", canonical: "/one", directories: ["/one"] }
  expect(
    decodeStore("snapshot", defaults, {
      git: [null, { directory: "/one", branch: 1 }],
      projects: [project, { ...project, directories: {} }],
      sessions: [{ id: "missing" }],
    }),
  ).toEqual({ ...defaults, projects: [project] })
  expect(decodeStore("aliases", { list: [] }, { list: [null, { name: "Broken" }] })).toEqual({ list: [] })
  expect(decodeStore("folderSize", { px: 14 }, { px: 700 })).toEqual({ px: 14 })
})

test("restore only registered Loom panels in order, preserving unavailable tabs and native selections", async () => {
  const { ctx, tick } = fixture()
  const routed = { id: "one", serverId: "local" }
  ctx.id = "loom"
  let tabs = [{ sessionId: "one", server: "local" }]
  let panels = ["loom:prs", "other:pr", "loom:pr/owner/tool/7", "loom:changes/owner/tool/7", "loom:changes"]
  const selected = "changes/owner/tool/7"
  const opened = []
  ctx.services.Tabs = { List: () => tabs, Changed: signal() }
  ctx.services.Sessions = { Routed: () => routed, RoutedChanged: signal() }
  ctx.services.Layout = {
    StoredPanels: () => panels,
    PanelState: (id) => (id === selected ? "visible" : "listed"),
    OpenPanel: (id, options) => opened.push([id, options.instance, options.mode, options.background]),
  }
  const storage = ctx.services.Store.Value("closedPanels", { list: [] })
  ctx.services.Store.Value = () => storage
  const available = new Set(["prs", "changes"])
  const history = installPanelHistory(ctx, available)
  await tick()
  history.changed("one")
  tabs = []
  routed.id = "two"
  ctx.services.Tabs.Changed.Fire()
  await tick()
  expect(storage.Get().list).toEqual([
    { session: "one", ids: ["prs", "pr/owner/tool/7", selected, "changes"], selected },
  ])
  panels = []
  routed.id = "one"
  tabs = [{ sessionId: "one", server: "local" }]
  ctx.services.Sessions.RoutedChanged.Fire()
  await tick()
  expect(opened).toEqual([
    ["prs", undefined, "append", true],
    ["changes", selected, "append", true],
    ["changes", undefined, "append", true],
    ["changes", selected, "select", true],
  ])
  expect(storage.Get().list[0].ids).toEqual(["pr/owner/tool/7"])
  available.add("pr")
  panels = ["other:pr"]
  ctx.services.Tabs.Changed.Fire()
  await tick()
  expect(opened.slice(4)).toEqual([["pr", "pr/owner/tool/7", "append", true]])
  expect(storage.Get().list).toEqual([])
  for (const id of [
    "pr/owner/../7",
    "pr/owner/tool/0",
    "other:prs",
    "changes/a/b/-1",
    "pr/owner/tool/1?x",
    "pr/a/b/9007199254740992",
  ])
    expect(panelRoute(id)).toBeUndefined()
})

test("session dashboard saves merge across windows without resetting legacy queue preferences", async () => {
  const { ctx, tick } = fixture()
  const base = {
    key: "one",
    query: "",
    sources: ["requested", "sprint"],
    sort: "latest",
    collapsed: ["done"],
    top: 345,
    width: 402,
  }
  const storage = ctx.services.Store.Value("prQueueViews", { list: [base] })
  ctx.services.Store.Value = () => storage
  const views = panelViews(ctx)
  const patch = { query: "visible", top: 0 }
  views.save({ ...base, ...patch }, patch)
  expect(views.get("one").query).toBe("visible")
  expect(storage.Get().list[0].query).toBe("")
  const other = { ...base, key: "other" }
  storage.Set({ list: [{ ...base, width: 444 }, other] })
  await tick()
  expect(storage.Get().list).toEqual([other, { ...base, width: 444, top: 0, query: "visible" }])
  views.save({ ...views.get("one"), sources: ["mine"] }, { sources: ["mine"] })
  ctx.Disposing.Fire()
  expect(storage.Get().list[1].sources).toEqual(["mine"])
})

test("new thread replies persist until seen, excluding resolved threads and local replies", () => {
  const { ctx } = fixture()
  const makeStore = ctx.services.Store.Value
  const stores = new Map()
  ctx.services.Store.Value = (name, value) => {
    if (!stores.has(name)) stores.set(name, makeStore(name, value))
    return stores.get(name)
  }
  const comments = conversations(ctx, () => {})
  const first = { author: "reviewer", url: "first", created: 500000 }
  const pr = { repo: "example/demo", number: 17, viewer: "me", conversation: [], threads: [{ comments: [first] }] }
  comments.observed(pr)
  expect(comments.fresh(pr).size).toBe(0)
  const next = { ...first, url: "next", created: 510000 }
  pr.threads[0].comments.push(next, { ...next, url: "another" }, { ...next, author: "me", url: "mine" })
  pr.threads.push({ resolved: true, comments: [{ ...next, url: "resolved" }] })
  comments.seen(pr, ["next"])
  expect([...conversations(ctx, () => {}).fresh(pr)]).toEqual(["another"])
  comments.seen(pr)
  expect(comments.fresh(pr).size).toBe(0)
})
test("conversation marks follow the repository and edits, ignoring your own replies and routine bot edits", () => {
  const { ctx } = fixture()
  const comments = conversations(ctx, () => {})
  const bot = { author: "ci", id: "job", isBot: true, body: "Success", created: 10 }
  const reply = { author: "reviewer", id: "reply", body: "Thanks", created: 20 }
  const pr = {
    repo: "Example/Demo",
    number: 17,
    viewer: "me",
    threads: [],
    conversation: [bot, reply, { ...reply, id: "own", author: "me" }],
  }
  comments.observed(pr)
  expect(comments.label({ ...pr, repo: "example/demo" })).toBe("2 unread")
  expect(comments.label({ ...pr, repo: "another/demo" })).toBe("")
  comments.mark(pr, bot, true)
  comments.mark(pr, reply, true)
  expect(comments.label(pr)).toBe("")
  bot.edited = 110000
  reply.edited = 110000
  expect([...comments.unread(pr)]).toEqual(["reply"])
  bot.body = "Build failed"
  expect([...comments.unread(pr)]).toEqual(["job", "reply"])
  expect(comments.label({ ...pr, othersCommentedAt: 30 })).toBe("New comments")
  let undo
  ctx.services.Toast = {
    Show: ({ actions }) => {
      undo = actions[0].run
    },
  }
  comments.markAll(pr)
  expect(comments.unread(pr).size).toBe(0)
  undo()
  expect([...comments.unread(pr)]).toEqual(["job", "reply"])
})

const session = (id, directory = "/work") => ({
  id,
  title: id,
  projectID: "work",
  location: { directory },
  time: { created: 1 },
})
const page = (data, next) => ({ ok: true, json: { data, cursor: { next } } })

test("session index replaces snapshots atomically, ignores a superseded page and refreshes renamed rows in place", async () => {
  const { ctx, tick, events, jobs } = fixture()
  const slow = Promise.withResolvers()
  const paths = []
  const replies = [
    page([session("old")], "p/2"),
    slow.promise,
    page([session("live", "/other")]),
    { ok: true, json: { data: { ...session("live", "/other"), title: "Renamed" } } },
    page([]),
  ]
  ctx.services.Server.RequestAsync = asDesktop((_method, path) => {
    paths.push(path)
    return replies.shift()
  })
  const index = sessionIndex(ctx, [decodeSnapshot()], () => {})
  function decodeSnapshot() {
    return { id: "cached", directory: "/work", title: "Cached", updated: 0, projectID: "work" }
  }
  await tick()
  expect(index.list().map((s) => s.id)).toEqual(["cached"])
  expect(paths[1]).toContain("cursor=p%2F2")
  events.get("session.moved").Fire({ data: {} })
  slow.resolve(page([session("stale")]))
  await tick()
  await tick()
  expect(index.list().map((s) => s.directory)).toEqual(["/other"])
  events.get("session.renamed").Fire({ data: { sessionID: "live" } })
  await tick()
  expect(paths.at(-1)).toBe("/api/session/live")
  expect(index.list()[0].title).toBe("Renamed")
  events.get("session.archived").Fire({ data: {} })
  await tick()
  expect(index.snapshot()).toEqual([])
  index.refresh()
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("a rename during the initial load survives a stale first page without indexing unrelated sessions", async () => {
  const { ctx, tick, events, jobs } = fixture()
  const first = Promise.withResolvers()
  const paths = []
  ctx.services.Server.RequestAsync = asDesktop((_method, path) => {
    paths.push(path)
    if (paths.length === 1) return first.promise
    return { ok: true, json: { data: { ...session("new"), title: "Renamed" } } }
  })
  const index = sessionIndex(ctx, [], () => {})
  await tick()
  for (const sessionID of ["new", "child"]) events.get("session.renamed").Fire({ data: { sessionID } })
  first.resolve(page([session("new")]))
  await tick()
  await tick()
  expect(index.list().map((row) => row.title)).toEqual(["Renamed"])
  expect(paths.slice(1)).toEqual(["/api/session/new"])
  expect(jobs.size).toBe(0)
})

function sprintFixture() {
  const env = fixture()
  const reads = []
  let visible = true
  const data = {
    groups: () => ({ groups: [] }),
    rpc: asDesktop((_method, input) => {
      const request = Promise.withResolvers()
      reads.push({ ...request, input })
      return request.promise
    }),
  }
  const records = createPrData(env.ctx, data, () => visible)
  return {
    ...env,
    records,
    reads,
    hide: () => {
      visible = false
    },
    show: () => {
      visible = true
    },
  }
}

test("two Sprint consumers share a poll, stop while hidden and resume without caching a miss", async () => {
  const { records, reads, hide, show, tick, jobs, ctx } = sprintFixture()
  const first = records.readSprint()
  await records.readSprint()
  expect(reads).toHaveLength(1)
  reads[0].resolve({ status: "unavailable", refreshing: true })
  await first
  expect(jobs.size).toBe(1)
  hide()
  await tick()
  expect(reads).toHaveLength(1)
  show()
  await records.readSprint()
  await tick()
  expect(reads[1].input.poll).toBe(true)
  reads[1].resolve({ status: "unavailable" })
  await tick()
  const recovery = records.readSprint()
  reads[2].resolve({ status: "ok", tickets: [{ id: "new", prs: [] }] })
  await recovery
  await records.readSprint()
  expect(reads).toHaveLength(3)
  const refresh = records.readSprint(true)
  reads[3].resolve({ status: "error", message: "GitHub unavailable", refreshing: true })
  await refresh
  expect(records.snapshot().sprint.tickets[0].id).toBe("new")
  expect(records.snapshot().sprintError).toBe("GitHub unavailable")
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

test("review writes during a Sprint read request one fresh result, only while visible", async () => {
  const { records, reads, hide, tick } = sprintFixture()
  const first = records.readSprint()
  await records.readSprint(true)
  await records.readSprint(true)
  expect(reads).toHaveLength(1)
  reads[0].resolve({ status: "ok", tickets: [] })
  await first
  expect(reads).toHaveLength(2)
  expect(reads[1].input.force).toBe(true)
  await records.readSprint(true)
  hide()
  reads[1].resolve({ status: "ok", tickets: [] })
  await tick()
  expect(reads).toHaveLength(2)
})

test("a late reply cannot start polling a closed Sprint or write through a disconnect", async () => {
  const { records, reads, hide, show, ctx, jobs } = sprintFixture()
  const first = records.readSprint()
  hide()
  reads[0].resolve({ status: "unavailable", refreshing: true })
  await first
  expect(jobs.size).toBe(0)
  show()
  const second = records.readSprint(true)
  ctx.services.Server.Connected.Fire(false)
  ctx.services.Server.RequestAsync = async () => ({ ok: false })
  await timers.outlast()
  reads[1].resolve({ status: "ok", tickets: [{ id: "old" }] })
  await second
  expect(records.snapshot().sprint).toBeUndefined()
  ctx.services.Server.OnEvent("server.connected").Fire({ data: {} })
  expect(reads).toHaveLength(3)
  reads[2].resolve({ status: "ok", tickets: [] })
  await reads[2].promise
  expect(records.snapshot().sprintError).toBe("")
})

test("old team and account results cannot overwrite the visible Sprint after a switch", async () => {
  const { records, reads, tick, jobs } = sprintFixture()
  const first = records.readSprint()
  records.teams.Set({ hidden: ["a"] })
  expect(reads[1].input.hiddenTeams).toEqual(["a"])
  records.reset()
  reads[2].resolve({ status: "ok", tickets: [{ id: "new", prs: [] }] })
  reads[1].resolve({ status: "ok", tickets: [{ id: "old" }], refreshing: true })
  reads[0].reject(new Error("Late failure"))
  await first
  await tick()
  expect(records.snapshot().sprint.tickets[0].id).toBe("new")
  expect(records.snapshot().sprintError).toBe("")
  expect(jobs.size).toBe(0)
  records.enabled.Set({ shown: false })
  expect(records.snapshot().sprint).toBeUndefined()
  expect(reads).toHaveLength(3)
})

test("focus rechecks a warm Sprint, drops signed-out tickets and never polls a hidden view", async () => {
  const { records, reads, ctx, jobs, hide, tick } = sprintFixture()
  const initial = records.readSprint()
  reads[0].resolve({ status: "ok", tickets: [{ id: "previous", prs: [] }] })
  await initial
  ctx.FocusChanged.Fire(true)
  expect(reads[1].input.poll).toBe(true)
  reads[1].resolve({ status: "needs-auth", tickets: [] })
  await tick()
  expect(records.snapshot().sprint.tickets).toEqual([])
  hide()
  ctx.FocusChanged.Fire(true)
  expect(reads).toHaveLength(2)
  expect(jobs.size).toBe(0)
})

test("late GitHub replies cannot cross a server reconnect", async () => {
  const { records, reads, ctx, hide } = sprintFixture()
  hide()
  const first = records.readLists()
  ctx.services.Server.Connected.Fire(false)
  ctx.services.Server.OnEvent("server.connected").Fire({ data: {} })
  const second = records.readLists()
  reads[0].resolve({ status: "ok", prs: [{ title: "old" }] })
  reads[1].resolve({ status: "ok", requested: [] })
  await first
  expect(records.snapshot().listing).toBe(true)
  expect(records.snapshot().lists).toBeUndefined()
  reads[2].resolve({ status: "ok", prs: [] })
  reads[3].resolve({ status: "ok", requested: [] })
  await second
  expect(records.snapshot().lists.prs).toEqual([])
})

test("a removed ticket cannot come back with a late GitHub status after a team change", async () => {
  const { records, reads, tick } = sprintFixture()
  const pending = records.readSprint()
  reads[0].resolve({
    status: "ok",
    tickets: [{ prs: [{ id: "one", repo: "example/tool", number: 8, state: "open" }] }],
  })
  await tick()
  expect(reads[1].input.ids).toEqual(["one"])
  records.teams.Set({ hidden: ["old"] })
  reads[2].resolve({ status: "ok", tickets: [] })
  await tick()
  reads[1].resolve({ status: "ok", statuses: { one: { review: "APPROVED" } } })
  await pending
  expect(records.snapshot().sprint.tickets).toEqual([])
})

test("a changed GitHub connection drops outstanding reviews and a status failure keeps the new list usable", async () => {
  const { records, reads, ctx, hide, tick } = sprintFixture()
  hide()
  const pr = { repo: "example/tool", number: 9, id: "nine", title: "First", headSha: "a" }
  const first = records.readLists()
  await records.readLists(true)
  expect(reads).toHaveLength(2)
  reads[0].resolve({ status: "ok", prs: [pr] })
  reads[1].resolve({ status: "ok", requested: [] })
  await tick()
  expect(reads[2].input).toEqual({ ids: ["nine"], merge: true })
  expect(records.snapshot().pendingStatuses).toBe(1)
  ctx.services.Server.Connected.Fire(false)
  ctx.services.Server.OnEvent("server.connected").Fire({ data: {} })
  const next = records.readLists()
  reads[3].resolve({ status: "ok", prs: [{ ...pr, title: "Next", headSha: "b" }] })
  reads[4].resolve({ status: "ok", requested: [] })
  await tick()
  reads[5].resolve({ status: "error", message: "Rate limited" })
  await next
  reads[2].resolve({ status: "ok", statuses: { nine: { checks: "SUCCESS" } } })
  await first
  expect(records.snapshot().listError).toContain("Rate limited")
  expect(records.snapshot().lists.prs[0].title).toBe("Next")
  expect(records.snapshot().lists.prs[0].checks).toBeUndefined()
  const retry = records.readLists(true)
  reads[6].resolve({ status: "ok", prs: [pr] })
  reads[7].resolve({ status: "ok", requested: [] })
  await tick()
  reads[8].resolve({ status: "ok", statuses: { nine: { checks: "SUCCESS", mergeState: "CLEAN" } } })
  await retry
  expect(records.snapshot().lists.prs[0].mergeState).toBe("CLEAN")
  expect(records.snapshot().listError).toBe("")
})
