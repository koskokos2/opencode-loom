import { afterEach, beforeEach, expect, test } from "bun:test"
import { find, flatten, host, loadGui, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

const ok = (json) => ({ ok: true, status: 200, json })
const failure = { ok: false, status: 500 }
const session = (id, directory, projectID = "app") => ({
  id,
  title: id,
  projectID,
  location: { directory },
  time: { created: 1 },
})
const states = ({ directories }) => ({ states: directories.map((directory) => ({ directory, branch: "main" })) })

/** The sidebar's data against an in-memory server. Tests change `server` to change its answers. */
function open({ stores = {}, store, folders = { app: ["/work/app"] }, sessions = [session("a", "/work/app")] } = {}) {
  const { ctx } = host({ stores })
  if (store) ctx.services.Store = store
  const server = {
    folders,
    sessions,
    older: /** @type {object[] | undefined} */ (undefined),
    fails: () => false,
    search: async () => ok({}),
    git: states,
  }
  const requests = []
  const checks = []
  const events = new Map()
  ctx.FocusChanged = signal()
  Object.assign(ctx.services.Sessions, { List: () => [], Get: () => undefined, Changed: signal() })
  ctx.services.Tabs.Changed = signal()
  ctx.services.Workspace = { OpenInApps: () => [] }
  ctx.services.Servers = { Current: () => "local" }
  Object.assign(ctx.services.Server, {
    OnEvent: (name) => {
      if (!events.has(name)) events.set(name, signal())
      return events.get(name)
    },
    RequestAsync: async (method, path, body) => {
      requests.push(method + " " + path)
      if (server.fails(path)) return failure
      if (path === "/api/worktree/refresh") return server.search(body)
      if (path === "/api/project")
        return ok(Object.entries(server.folders).map(([id, [canonical]]) => ({ id, canonical })))
      if (path.startsWith("/api/worktree?"))
        return ok(server.folders[path.split("=")[1]].map((directory) => ({ directory })))
      if (path.startsWith("/api/session?")) {
        const query = new URLSearchParams(path.split("?")[1])
        if (query.has("directory"))
          return ok({ data: server.older.filter((row) => row.location.directory === query.get("directory")) })
        return ok({ data: server.sessions, cursor: server.older ? { next: "more" } : {} })
      }
      if (path.startsWith("/api/session/"))
        return ok({ data: server.sessions.find((row) => path.endsWith("/" + row.id)) })
      return ok({ data: [] })
    },
    RpcAsync: async (_id, method, input) => {
      if (method !== "gitState") return ok({ output: {} })
      checks.push(input.directories)
      return ok({ output: await server.git(input) })
    },
  })
  const data = loadGui("data.js").createData(ctx)
  return {
    ctx,
    data,
    server,
    requests,
    checks,
    fire: (name, payload) => events.get(name).Fire({ type: name, data: payload }),
    paths: () => data.groups().groups.map((group) => group.path),
    clear: () => {
      requests.length = 0
      checks.length = 0
    },
  }
}

test("a project whose worktrees can't be read keeps its folders, and the others still update", async () => {
  const { data, server, paths, fire } = open({
    folders: { app: ["/work/app", "/work/app-fix"], site: ["/work/site"] },
    sessions: [],
  })
  await timers.settle()
  server.folders.site = ["/work/site", "/work/site-new"]
  server.fails = (path) => path === "/api/worktree?projectID=app"
  fire("project.updated", {})
  timers.step()
  await new Promise((resolve) => setImmediate(resolve))
  expect(paths()).toEqual(["/work/app", "/work/app-fix", "/work/site", "/work/site-new"])
  expect(data.error()).toBe("Could not refresh worktrees")
  server.fails = () => false
  await timers.settle()
  expect(data.error()).toBe("")
})

test("a saved group keeps folders missing from a failed or partial read, and drops them after a complete one", async () => {
  const group = { id: "g", name: "Tools", color: "purple", created: 1, members: ["/work/app", "/scratch/tool"] }
  const { ctx, data, server, fire } = open({
    stores: { folderGroups: { list: [group] } },
    sessions: [session("a", "/work/app"), session("tool", "/scratch/tool", "global")],
  })
  const members = () => data.prefs.groups.Get().list[0].members
  await timers.settle()
  expect(members()).toEqual(group.members)

  // One reply is lost, and another session changes before the list is read again.
  server.fails = (path) => path.startsWith("/api/session?")
  server.sessions = [session("a", "/work/app")]
  data.index.refresh()
  timers.step()
  await new Promise((resolve) => setImmediate(resolve))
  fire("session.renamed", { sessionID: "a" })
  await timers.settle()
  expect(data.index.complete()).toBe(false)
  expect(members()).toEqual(group.members)

  server.fails = (path) => path.startsWith("/api/worktree?")
  data.index.refresh()
  ctx.FocusChanged.Fire(true)
  await timers.settle()
  expect(members()).toEqual(group.members)

  server.fails = () => false
  await timers.settle()
  expect(members()).toEqual(["/work/app"])
})

test("searching for worktrees holds up neither Git status nor new folders, and never overlaps", async () => {
  const { data, server, requests, checks, paths, fire, clear } = open()
  await timers.settle()
  clear()
  const searches = []
  server.search = () => {
    const search = Promise.withResolvers()
    searches.push(search)
    return search.promise
  }
  data.discover()
  await timers.settle()
  expect(searches).toHaveLength(1)
  clear()
  data.refreshFolder("/work/app")
  await timers.settle()
  expect(checks).toEqual([["/work/app"]])

  server.folders.app = ["/work/app", "/work/app-fix"]
  fire("worktree.updated", { projectID: "app" })
  void data.refresh()
  await timers.settle()
  expect(paths()).toEqual(["/work/app", "/work/app-fix"])
  expect(data.git.get("/work/app-fix")?.branch).toBe("main")
  expect(searches).toHaveLength(1)

  // A refresh asked for during the search gets one of its own, and its folders appear without an event.
  server.folders.app = ["/work/app", "/work/app-late"]
  searches[0].resolve(ok({}))
  await timers.settle()
  expect(searches).toHaveLength(2)
  searches[1].resolve(ok({}))
  await timers.settle()
  expect(paths()).toEqual(["/work/app", "/work/app-late"])
  expect(searches).toHaveLength(2)
  expect(requests.filter((line) => line.startsWith("POST"))).toHaveLength(1)
})

test("a subagent reads nothing, and a new session reads folders only when its own isn't listed", async () => {
  const { server, requests, checks, paths, fire, clear } = open({
    folders: { app: ["/work/app"], site: ["/work/site"] },
  })
  await timers.settle()
  paths()
  await timers.settle()
  clear()
  fire("session.created", {
    sessionID: "child",
    parentID: "a",
    projectID: "app",
    location: { directory: "/work/app" },
  })
  await timers.settle()
  expect([requests, checks]).toEqual([[], []])

  server.sessions = [...server.sessions, session("b", "/work/site", "site")]
  fire("session.created", { sessionID: "b", projectID: "site", location: { directory: "/work/site" } })
  await timers.settle()
  expect(requests.every((line) => line.startsWith("GET /api/session?"))).toBe(true)
  expect(checks).toEqual([])

  clear()
  server.folders.api = ["/work/api"]
  server.sessions = [...server.sessions, session("c", "/work/api", "api")]
  fire("session.created", { sessionID: "c", projectID: "api", location: { directory: "/work/api" } })
  await timers.settle()
  expect(paths()).toContain("/work/api")
  await timers.settle()
  expect(requests).toContain("GET /api/project")
  expect(checks).toEqual([["/work/api"]])
})

test("a folder shown again gets its Git status at once and isn't taken for idle before that", async () => {
  const { ctx, data, server, checks, paths, clear } = open({
    stores: { folders: { hidden: ["/work/app"] }, idleFolders: { hide: true } },
    sessions: [],
  })
  const { rowSelector } = loadGui("model.js")
  const shown = () => rowSelector(data, new Map())("", false).list.rows.map((row) => row.group.path)
  await timers.settle()
  expect(paths()).toEqual(["/work/app"])
  expect(shown()).toEqual([])
  clear()
  const reply = Promise.withResolvers()
  server.git = () => reply.promise
  ctx.services.Store.Value("folders").Set({ hidden: [] })
  expect(shown()).toEqual(["/work/app"])
  await timers.settle()
  expect(checks).toEqual([["/work/app"]])
  expect(shown()).toEqual(["/work/app"])
  reply.resolve({ states: [{ directory: "/work/app", branch: "main", changes: 2 }] })
  await timers.settle()
  expect(data.git.get("/work/app").changes).toBe(2)
  expect(shown()).toEqual(["/work/app"])
  server.git = states
  data.refreshFolder("/work/app")
  await timers.settle()
  expect(shown()).toEqual([])
})

test("a folder's globally pinned session counts towards its place in Most recent", () => {
  const { groupSessions, visibleRows } = loadGui("model.js")
  const row = (id, directory, updated) => ({ id, title: id, serverId: "local", directory, updated })
  const model = groupSessions(
    [row("pin", "/work/busy", 100), row("old", "/work/quiet", 5)],
    [],
    [{ id: "p", directories: ["/work/busy", "/work/quiet"] }],
    { local: [], global: ["pin"] },
  )
  const { rows } = visibleRows(model, new Map(), new Set(), "", {
    recentFolders: true,
    groups: [],
    hidden: new Set(),
    limits: new Map(),
    limit: 5,
    unread: new Set(),
    ignore: {},
  })
  expect(rows.map((entry) => entry.key)).toEqual(["session-pin", "dir-/work/busy", "dir-/work/quiet", "session-old"])
})

test("a local restart is caught up with while the window works with another server, and moving there reads nothing", async () => {
  const { ctx, data, server, requests, paths, fire, clear } = open()
  await timers.settle()
  clear()
  ctx.services.Servers.Current = () => "remote"
  ctx.services.Server.Connected.Fire(true)
  ctx.services.Server.Connected.Fire(false)
  await timers.settle()
  expect(requests.filter((request) => !request.includes("/api/session"))).toEqual([])
  server.folders.app = ["/work/app", "/work/app-fix"]
  server.sessions = [session("a", "/work/app"), session("b", "/work/app-fix")]
  fire("server.connected", {})
  await timers.settle()
  expect(paths()).toEqual(["/work/app", "/work/app-fix"])
  expect(data.index.list().map((row) => row.id)).toEqual(["a", "b"])
})

test("a second window keeps a grouped folder only the first one lists", async () => {
  const first = open()
  const second = open({ store: first.ctx.services.Store })
  await timers.settle()
  first.ctx.services.Tabs.List = () => [{ id: "d", kind: "draft", server: "local", directory: "/scratch" }]
  first.ctx.services.Tabs.Changed.Fire()
  const group = { id: "g", name: "Tools", color: "purple", created: 1, members: ["/work/app", "/scratch"] }
  first.data.prefs.groups.Set({ list: [group] })
  await timers.settle()
  second.ctx.FocusChanged.Fire(true)
  await timers.settle()
  const members = () => second.data.prefs.groups.Get().list[0].members
  expect(members()).toEqual(group.members)
  // Closed where it was listed, it goes.
  first.ctx.services.Tabs.List = () => []
  first.ctx.services.Tabs.Changed.Fire()
  await timers.settle()
  expect(members()).toEqual(["/work/app"])
})

test("a grouped worktree deleted while Desktop was closed leaves its group", async () => {
  const project = { id: "app", name: "", canonical: "/work/app", directories: ["/work/app", "/work/old"] }
  const { data } = open({
    stores: {
      snapshot: { sessions: [], projects: [project], git: [], prs: [] },
      folderGroups: {
        list: [{ id: "g", name: "Tools", color: "purple", created: 1, members: ["/work/app", "/work/old"] }],
      },
    },
  })
  await timers.settle()
  expect(data.prefs.groups.Get().list[0].members).toEqual(["/work/app"])
})

test("pins and unread marks set in two windows are all kept", async () => {
  const first = open()
  const second = open({ store: first.ctx.services.Store })
  await timers.settle()
  const { sessionActions } = loadGui("session-actions.js")
  const folder = { path: "/work/app", key: "app\n/work/app" }
  const windows = [first, second].map(({ ctx, data }) => {
    ctx.services.Sessions.RoutedChanged = signal()
    return { data, actions: sessionActions(ctx, data, () => {}) }
  })
  // Both windows read the values before either one writes.
  for (const { data } of windows) [data.pins.Get(), data.marks.Get()]
  for (const [i, { actions }] of windows.entries()) {
    actions.pin({ id: "s" + i }, "local")
    await actions.options(undefined, { id: "s" + i }, folder, false).run("read")
  }
  expect(first.data.pins.Get().local).toEqual(["s0", "s1"])
  expect(first.data.marks.Get().unread).toEqual(["s0", "s1"])
})

/** A window with more sessions than it loads, and a group of folders that only older sessions, or none, are in. */
async function crowded() {
  const group = { id: "g", name: "Tools", color: "purple", created: 1, members: ["/work/app", "/old", "/gone"] }
  const app = open({
    stores: { folderGroups: { list: [group] } },
    sessions: [session("a", "/work/app"), session("b", "/old", "x"), session("c", "/gone", "y")],
  })
  app.server.older = [session("b", "/old", "x")]
  await timers.settle()
  app.server.sessions = [session("a", "/work/app")]
  app.clear()
  return {
    ...app,
    lookups: () => app.requests.filter((line) => line.includes("directory=")).length,
    members: () => app.data.prefs.groups.Get().list[0].members,
    reload: async () => {
      app.data.index.refresh()
      app.ctx.FocusChanged.Fire(true)
      await timers.settle()
    },
  }
}

test("with more sessions than are loaded, a group loses only the folders the server has no session in", async () => {
  const { data, members, lookups, reload } = await crowded()
  expect(members()).toEqual(["/work/app", "/old", "/gone"])
  await reload()
  expect(data.index.complete()).toBe(false)
  expect(members()).toEqual(["/work/app", "/old"])
  // Redraws ask nothing. The next read of the folders asks again.
  const asked = lookups()
  expect(asked).toBe(2)
  for (let i = 0; i < 5; i++) {
    data.invalidate()
    await timers.settle()
  }
  expect(lookups()).toBe(asked)
  await reload()
  expect(lookups()).toBe(asked + 1)
})

test("a group keeps its folders while the server can't say whether they still have sessions", async () => {
  const failed = await crowded()
  failed.server.fails = (path) => path.includes("directory=")
  await failed.reload()
  expect(failed.members()).toEqual(["/work/app", "/old", "/gone"])
  failed.server.fails = () => false
  await failed.reload()
  expect(failed.members()).toEqual(["/work/app", "/old"])

  const offline = await crowded()
  offline.ctx.services.Server.IsLive = () => false
  await offline.reload()
  offline.data.invalidate()
  await timers.settle()
  expect(offline.requests).toEqual([])
  expect(offline.members()).toEqual(["/work/app", "/old", "/gone"])
})

test("a folder that is listed again before the server answers stays in its group", async () => {
  const { ctx, server, members, reload } = await crowded()
  const { RequestAsync } = ctx.services.Server
  const answers = []
  ctx.services.Server.RequestAsync = async (method, path, ...rest) => {
    if (path.includes("directory=")) await new Promise((resolve) => answers.push(resolve))
    return RequestAsync(method, path, ...rest)
  }
  await reload()
  expect(answers.length).toBeGreaterThan(0)
  server.folders.app = ["/work/app", "/gone"]
  await reload()
  for (const answer of answers) answer()
  await timers.settle()
  expect(members()).toEqual(["/work/app", "/old", "/gone"])
})

test("a subagent on screen counts as its parent being open in the sidebar", async () => {
  for (const id of ["a", "child"]) {
    const { ctx, data } = open({
      stores: { idleSessions: { hide: true } },
      sessions: [session("a", "/work/app"), session("b", "/work/app")],
    })
    const { Sessions } = ctx.services
    Object.assign(ctx.services.App, { ReducedMotion: () => true, ReducedMotionChanged: signal() })
    ctx.services.Theme = { Resolve: () => "#000000" }
    Sessions.Get = (asked) => (asked === "child" ? { id: asked, parentId: "a" } : undefined)
    Sessions.Routed = () => ({ id, serverId: "local", directory: "/work/app" })
    const { createTree } = loadGui("tree.js")
    const tree = createTree(ctx, data, {}, {})
    await timers.settle()
    const nodes = flatten(tree.render(false, "full"))
    const titles = nodes.flatMap(({ args: [props] }) =>
      props?.key?.startsWith?.("loom-session-") ? [[props.label, props.selected]] : [],
    )
    expect(titles).toEqual([["a", true]])

    let menu
    Object.assign(ctx, { AddPopover: (popover) => (menu = popover) })
    loadGui("sidebar-filter.js").installSidebarFilter(ctx, data, () => {})
    expect(find(menu.render({ dark: true }), "loom-filter-idle").label).toBe("Hide idle sessions, 1, checked")

    // A collapsed group stands in for the open session it hides.
    const group = { id: "g", name: "Tools", color: "purple", created: 1, members: ["/work/app"] }
    data.prefs.groups.Set({ list: [group] })
    data.tree.Set({ collapsed: ["group\ng"] })
    expect(find(tree.render(false, "full"), "loom-group-g").selected).toBe(true)
  }
})

/** A window with a group of these folders, where `list` sets which sessions the server has. */
async function regrouping(members, { more = false } = {}) {
  const group = { id: "g", name: "Tools", icon: "wrench", showName: true, color: "pink", created: 1, members }
  const folders = { a: "/work/app", one: "/one", two: "/two" }
  const app = open({ stores: { folderGroups: { list: [group] } }, sessions: [] })
  if (more) app.server.older = []
  const list = async (...ids) => {
    app.server.sessions = ids.map((id) => session(id, folders[id], id === "a" ? "app" : "global"))
    app.fire("session.archived", { sessionID: "x" })
    await timers.settle()
  }
  return { ...app, group, list, groups: () => app.data.prefs.groups.Get().list }
}

test("archiving a grouped folder's only session and undoing it brings back the folder in its group", async () => {
  for (const more of [false, true]) {
    const alone = await regrouping(["/one"], { more })
    await alone.list("a", "one")
    expect(alone.groups()).toEqual([alone.group])
    await alone.list("a")
    expect(alone.groups()).toEqual([])
    await alone.list("a", "one")
    expect(alone.groups()).toEqual([alone.group])

    // Both sessions go one after the other, and come back in the same order.
    const pair = await regrouping(["/one", "/two"], { more })
    for (const ids of [["one", "two"], ["two"], [], ["one"]]) await pair.list(...ids)
    expect(pair.groups()).toEqual([{ ...pair.group, members: ["/one"] }])
    await pair.list("one", "two")
    expect(pair.groups()).toEqual([pair.group])
  }
})

test("a folder that comes back stays out of a group that was ungrouped, and where it was put since", async () => {
  const ungrouped = await regrouping(["/work/app", "/one"])
  await ungrouped.list("a", "one")
  await ungrouped.list("a")
  expect(ungrouped.groups()[0].members).toEqual(["/work/app"])
  ungrouped.data.prefs.groups.Set({ list: [] })
  await ungrouped.list("a", "one")
  expect(ungrouped.groups()).toEqual([])

  const moved = await regrouping(["/work/app", "/one"])
  await moved.list("a", "one")
  await moved.list("a")
  const other = { ...moved.group, id: "h", members: ["/one"] }
  moved.data.prefs.groups.Set({ list: [...moved.groups(), other] })
  await moved.list("a", "one")
  expect(moved.groups().map(({ members }) => members)).toEqual([["/work/app"], ["/one"]])
})
