import { afterEach, expect, test } from "bun:test"
import { createArchive } from "../../gui/archive"
import { createFork } from "../../gui/fork"
import { gitEvents } from "../../gui/git-events"
import { tasks } from "../support/tasks"

const { moveTargets } = await import("../../gui/move-targets")
const { sessionActions } = await import("../../gui/session-actions")
const { rowAt, rowHeight } = await import("../../gui/row-layout")
const { folderDrag } = await import("../../gui/folder-drag")

let timers
afterEach(() => timers?.restore())

function signal() {
  const callbacks = []
  return { Connect: (cb) => callbacks.push(cb), Fire: (value) => callbacks.forEach((cb) => cb(value)) }
}
const item = (id, updated, extra) => ({ id, title: "Task " + id, updated, ...extra })

function workspace(go) {
  const events = new Map()
  const opened = []
  const requests = []
  const toasts = []
  let routed
  let now = 1000
  let tabs = []
  const items = [item("a", 3), item("b", 2), item("c", 1)]
  const group = { path: "/app", name: "app", key: "p\n/app", items }
  const server = { folders: ["/app"], states: [{ directory: "/app" }] }
  const RoutedChanged = signal()
  const family = { child: { id: "child", parentId: "a" }, grandchild: { id: "grandchild", parentId: "child" } }
  const ctx = {
    Disposing: signal(),
    services: {
      Server: {
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          const listener = events.get(name) || signal()
          events.set(name, listener)
          return listener
        },
        RequestAsync: async (method, path, body) => {
          requests.push([method, path, body])
          return { ok: true, json: server.folders.map((directory) => ({ directory })) }
        },
      },
      Sessions: { Routed: () => routed, RoutedChanged, Get: (id) => family[id] },
      System: { Now: () => now },
      Tabs: { Open: (target) => opened.push(target.sessionId || target.directory), List: () => tabs },
      Toast: { Show: (toast) => toasts.push(toast), Error: () => {} },
    },
  }
  const data = {
    prefs: { afterArchive: { Get: () => ({ go }) }, options: () => ({ byStatus: false }) },
    find: (id) => {
      const found = group.items.find((entry) => entry.id === id)
      return found && { group, item: found }
    },
    index: { list: () => group.items, refresh: () => {} },
    unread: () => new Set(),
    held: () => undefined,
    archiving: new Set(),
    projects: () => [{ id: "p", canonical: "/main", directories: ["/main", "/app"] }],
    rpc: async (_method, { directories }) => {
      requests.push(["gitState", ...directories])
      return { states: server.states }
    },
  }
  return {
    ctx,
    data,
    group,
    server,
    worktreesChanged: (projectID = "p") => events.get("worktree.updated").Fire({ data: { projectID } }),
    events,
    opened,
    requests,
    toasts,
    family,
    go: (id) => {
      routed = id && { id, serverId: "local" }
      RoutedChanged.Fire(routed)
    },
    /** Desktop delivers other events before it reports the new route. */
    drift: (id) => (routed = id && { id, serverId: "local" }),
    wait: (ms) => (now += ms),
    tabs: (ids) => (tabs = ids.map((sessionId) => ({ server: "local", sessionId }))),
    archived: (sessionID) => events.get("session.archived").Fire({ data: { sessionID } }),
  }
}

test("archiving the open session elsewhere follows the setting, even after its tab has closed", () => {
  const next = workspace("next")
  createArchive(next.ctx, next.data)
  next.go("b")
  next.archived("a")
  expect(next.opened).toEqual([])
  next.archived("b")
  expect(next.opened).toEqual(["c"])
  next.go("a")
  next.go(undefined)
  next.archived("a")
  expect(next.opened).toEqual(["c", "b"])
  next.go("a")
  next.go("c")
  next.wait(5000)
  next.archived("a")
  expect(next.opened).toHaveLength(2)

  const early = workspace("next")
  createArchive(early.ctx, early.data)
  early.go("a")
  early.wait(5000)
  early.drift()
  early.archived("a")
  expect(early.opened).toEqual(["b"])

  const previous = workspace("previous")
  createArchive(previous.ctx, previous.data)
  previous.go("c")
  previous.go("a")
  previous.archived("a")
  expect(previous.opened).toEqual(["c"])

  const stay = workspace("stay")
  createArchive(stay.ctx, stay.data)
  stay.go("a")
  stay.archived("a")
  expect(stay.opened).toEqual([])
})

/** A window on session "a" of a worktree that another window deletes. */
function elsewhere(go) {
  const w = workspace(go)
  createArchive(w.ctx, w.data)
  w.go("a")
  w.server.folders = ["/main"]
  w.server.states = []
  return w
}

test("a session archived with its deleted worktree leads to the main folder, or the previous session outside it", async () => {
  const next = elsewhere("next")
  next.worktreesChanged()
  for (const id of ["a", "b", "c"]) next.archived(id)
  await Bun.sleep(0)
  expect(next.opened).toEqual(["/main"])

  const previous = elsewhere("previous")
  previous.group.items.push(item("other", 0))
  previous.data.index.list = () =>
    previous.group.items.map((s) => ({ ...s, directory: s.id === "other" ? "/main" : "/app" }))
  for (const id of ["other", "b", "a"]) previous.go(id)
  previous.worktreesChanged()
  previous.archived("a")
  await Bun.sleep(0)
  expect(previous.opened).toEqual(["other"])

  const stay = elsewhere("stay")
  stay.worktreesChanged()
  stay.archived("a")
  await Bun.sleep(0)
  expect(stay.opened).toEqual([])
})

test("a folder that's still there is followed as the setting says after its project's worktrees change", async () => {
  // Another worktree changed; the folder is inside a checkout; the list can't be read; another project's changed.
  for (const change of [
    (w) => (w.server.folders = ["/main", "/app"]),
    (w) => (w.server.states = [{ directory: "/app" }]),
    (w) => (w.ctx.services.Server.RequestAsync = async () => ({ ok: false, status: 0 })),
    (w) => (w.data.rpc = async () => Promise.reject(new Error("Offline"))),
  ]) {
    const w = elsewhere("next")
    change(w)
    w.worktreesChanged()
    w.archived("a")
    await Bun.sleep(0)
    expect(w.opened).toEqual(["b"])
  }
  const w = elsewhere("next")
  w.worktreesChanged("another")
  w.archived("a")
  expect(w.opened).toEqual(["b"])
})

test("archiving here still moves on when Desktop closes the tab during the folder check", async () => {
  const w = workspace("next")
  const archive = createArchive(w.ctx, w.data)
  w.go("a")
  w.worktreesChanged()
  await archive(w.data.find("a").item, "/api/session/a")
  w.go("c")
  await Bun.sleep(0)
  expect(w.opened).toEqual(["b"])
})

test("a session opened while the folder is checked stays open", async () => {
  const w = elsewhere("next")
  w.worktreesChanged()
  w.archived("a")
  w.go("z")
  w.wait(5000)
  await Bun.sleep(0)
  expect(w.opened).toEqual([])
})

test("Undo reopens an archived session only if it had a tab, and Loom's own archive isn't counted twice", async () => {
  const w = workspace("next")
  const archive = createArchive(w.ctx, w.data)
  w.go("a")
  w.tabs(["a"])
  await archive(w.data.find("a").item, "/api/session/a")
  w.archived("a")
  expect(w.opened).toEqual(["b"])
  w.go("b")
  w.toasts[0].actions[0].run()
  await Bun.sleep(0)
  expect(w.opened).toEqual(["b", "a"])
  await archive(w.data.find("c").item, "/api/session/c")
  w.toasts[1].actions[0].run()
  await Bun.sleep(0)
  expect(w.requests.at(-1)).toEqual(["PATCH", "/api/session/c", { archived: false }])
  expect(w.opened).toEqual(["b", "a"])
})

/** A window with tabs for "a" and "z" whose archive of "a" waits for its answer. */
function archivingWithTabs(go, page = "a") {
  const w = workspace(go)
  w.group.items.push(item("z", 0))
  w.tabs(["a", "z"])
  let answer
  w.ctx.services.Server.RequestAsync = () => new Promise((resolve) => (answer = () => resolve({ ok: true })))
  const archive = createArchive(w.ctx, w.data)
  w.go("c")
  w.go(page)
  const done = archive(w.data.find("a").item, "/api/session/a")
  return {
    ...w,
    /** Desktop closes the tab and shows the next one, tells of the archive, and only then of the new route. */
    closed: (next) => {
      w.drift(next)
      w.archived("a")
      w.go(next)
    },
    answer: () => (answer(), done),
  }
}

test("Loom's own archive follows the setting after Desktop shows the next tab, whichever answer comes first", async () => {
  for (const [go, opened] of [
    ["previous", ["c"]],
    ["next", ["b"]],
    ["stay", []],
  ])
    for (const next of ["z", undefined]) {
      const early = archivingWithTabs(go)
      early.closed(next)
      expect(early.opened).toEqual(opened)
      await early.answer()
      expect(early.opened).toEqual(opened)

      const late = archivingWithTabs(go)
      await late.answer()
      expect(late.opened).toEqual(opened)
      late.closed(next)
      expect(late.opened).toEqual(opened)
    }
})

test("someone who opened another session during a slow archive stays there", async () => {
  for (const chosen of ["z", undefined])
    for (const first of ["closed", "answer"]) {
      const w = archivingWithTabs("previous")
      w.go(chosen)
      if (first === "closed") w.archived("a")
      await w.answer()
      if (first === "answer") w.archived("a")
      expect(w.opened).toEqual([])
    }
})

test("an archive with a deleted worktree still leads to the main folder after Desktop shows the next tab", async () => {
  const w = archivingWithTabs("next")
  w.server.folders = ["/main"]
  w.server.states = []
  w.ctx.services.Server.RequestAsync = async () => ({ ok: true, json: [{ directory: "/main" }] })
  w.worktreesChanged()
  w.closed("z")
  await Bun.sleep(0)
  expect(w.opened).toEqual(["/main"])
})

test("an archive that never got an answer says so, and a later one elsewhere still moves on", async () => {
  const w = workspace("next")
  const { Server } = w.ctx.services
  const { RequestAsync } = Server
  const alerts = []
  Server.IsLive = () => true
  w.ctx.services.Dialog = { AlertAsync: async (alert) => alerts.push(alert) }
  const { archive } = sessionActions(w.ctx, w.data, () => {})
  w.go("a")
  for (const [reply, body] of [
    [() => Promise.reject(new Error("Connection lost")), "Connection lost"],
    [async () => ({ ok: false }), "Could not update the session"],
  ]) {
    Server.RequestAsync = reply
    await archive(w.data.find("a").item, w.data.find("a").group, false)
    expect(alerts.pop()).toEqual({ title: "Session action failed", body })
    expect(w.data.archiving.size).toBe(0)
  }
  expect(w.toasts).toEqual([])
  expect(w.opened).toEqual([])
  w.archived("a")
  expect(w.opened).toEqual(["b"])

  // The same session can be archived again.
  Server.RequestAsync = RequestAsync
  await archive(w.data.find("a").item, w.data.find("a").group, false)
  expect(w.toasts).toHaveLength(1)
})

test("Fork lists prompts across pages and restores the chosen one in the fork's composer", async () => {
  timers = tasks()
  const prompt = (id, text) => ({ id, type: "user", text, time: { created: 5 } })
  const requests = []
  const written = []
  const window = { routed: undefined }
  let choice = "m1"
  let shown
  const fork = createFork({
    Disposing: signal(),
    services: {
      Composer: { Active: () => true, SetText: (text) => written.push(text) },
      Dialog: {
        SelectAsync: async (options) => {
          shown = options.options
          return choice
        },
      },
      I18n: { Date: () => "today" },
      Server: {
        EncodeUri: encodeURIComponent,
        RequestAsync: async (method, path, body) => {
          requests.push([method, path, body])
          if (method === "POST") return { ok: true, json: { data: { id: "fork" } } }
          return path.includes("cursor=")
            ? { ok: true, json: { data: [prompt("m1", "First\n  prompt")], cursor: {} } }
            : { ok: true, json: { data: [prompt("m2", "Second"), { type: "assistant" }], cursor: { next: "p 2" } } }
        },
      },
      Sessions: { Routed: () => window.routed },
      Tabs: { Open: () => {} },
    },
  })
  await fork("/api/session/s", () => {})
  expect(shown.map((option) => option.label)).toEqual(["Whole conversation", "Second", "First prompt"])
  expect(requests.map((request) => request[1])).toEqual([
    "/api/session/s/message?limit=100&order=desc&type=user",
    "/api/session/s/message?limit=100&cursor=p%202",
    "/api/session/s/fork",
  ])
  expect(requests.at(-1)[2]).toEqual({ before: "m1" })
  timers.step()
  expect(written).toEqual([])
  window.routed = { id: "fork", serverId: "local" }
  timers.step()
  expect(written).toEqual(["First\n  prompt"])
  choice = shown[0].value
  await fork("/api/session/s", () => {})
  expect(requests.at(-1)[2]).toEqual({})
  expect(timers.waiting.size).toBe(0)
  choice = null
  await fork("/api/session/s", () => {})
  expect(requests.at(-1)[0]).toBe("GET")
})

test("Move lists the project's own folders first, by recent activity and without hidden ones", () => {
  const folder = (path, updated) => ({ path, name: path.slice(1), items: updated ? [item(path, updated)] : [] })
  const groups = [folder("/api", 10), folder("/docs", 900), folder("/api-fix", 500), folder("/secret", 800)]
  const data = {
    projects: () => [{ id: "p", directories: ["/api", "/api-fix"] }],
    groups: () => ({ groups, pinned: [] }),
    git: new Map([["/api-fix", { branch: "fix/totals" }]]),
    prefs: { options: () => ({ hidden: new Set(["/secret"]) }), branch: { Get: () => ({ shown: true }) } },
  }
  const { project, options } = moveTargets(data, groups[0], 1000)
  expect(project.id).toBe("p")
  expect(options.map((option) => option.value)).toEqual(["/api-fix", "/docs"])
  expect(options[0].description).toStartWith("fix/totals · 1 session, ")
})

test("Git counts follow each step that touched files, each finished shell command and changes made outside", () => {
  const w = workspace("stay")
  const touched = []
  let all = 0
  gitEvents(w.ctx, {
    schedule: () => {},
    touch: (path) => touched.push(path),
    touchAll: () => all++,
    fetched: () => {},
  })
  // Desktop puts an event's folder inside its payload.
  const fire = (type, directory, data) =>
    w.events.get(type).Fire({ type, serverId: "local", data: { ...data, eventLocation: { directory } } })
  fire("session.step.ended", "/app", { sessionID: "a", files: [] })
  expect(touched).toEqual([])
  fire("session.step.ended", "/app", { sessionID: "a", files: ["x.ts"] })
  fire("session.step.ended", "/lib", { sessionID: "a" })
  fire("session.shell.ended", "/tools", { sessionID: "a" })
  fire("vcs.branch.updated", "/docs", { branch: "topic" })
  fire("file.edited", "/site", { file: "x.ts" })
  expect(touched).toEqual(["/app", "/lib", "/tools", "/docs", "/site"])
  expect(all).toBe(0)
})

test("a drag finds the row below by its height and says what letting go would do", () => {
  const group = (path) => ({ path, name: path.slice(1), items: [] })
  const collection = { id: "g", members: ["/a", "/b"], color: "cyan" }
  const rows = [
    { key: "group\ng", group: group("/a"), collection, open: true },
    { key: "dir-/a", group: group("/a"), open: true, member: "g" },
    { key: "session-1", group: group("/a"), item: item("1", 1), member: "g" },
    { key: "dir-/b", group: group("/b"), open: false, member: "g" },
    { key: "dir-/c", group: group("/c"), open: true },
    { key: "session-2", group: group("/c"), item: item("2", 1) },
    { key: "dir-/d", group: group("/d"), open: true },
  ]
  const data = {
    git: new Map([["/b", { branch: "main" }]]),
    prs: new Map(),
    prefs: {
      folderSize: { Get: () => ({ px: 14 }) },
      branch: { Get: () => ({ shown: true }) },
      counts: { Get: () => ({ shown: true }) },
    },
  }
  expect(rows.map((_, i) => rowHeight(data, rows, i))).toEqual([24, 30, 26, 55, 33, 26, 40])
  const calls = []
  const drag = folderDrag(
    { CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }) },
    {
      groups: () => [collection],
      visible: () => true,
      join: (id, path) => calls.push(["join", id, path]),
      leave: (path) => calls.push(["leave", path]),
      create: (paths) => calls.push(["create", ...paths]),
    },
  )
  const drop = (from, y, cancelled = false) => {
    calls.length = 0
    const path = rows[from].group.path
    const handle = drag.handler(
      path,
      false,
      (event) => rows[rowAt(data, rows, from, event.y) ?? -1],
      () => calls.push(["click", path]),
    )
    for (const phase of ["down", "move", "up"]) handle({ phase, dx: 0, dy: y - 15, y, cancelled })
    return calls[0]
  }
  // A release that never moved is a click, unless Desktop cancelled it.
  expect(drop(1, 17)).toEqual(["click", "/a"])
  expect(drop(1, 17, true)).toBeUndefined()
  // Within its own group: a session, the group's heading and the other member.
  expect(drop(1, 40)).toBeUndefined()
  expect(drop(1, -10)).toBeUndefined()
  expect(drop(1, 90)).toBeUndefined()
  // Out of the group: onto a folder, and onto a session outside every group.
  expect(drop(1, 125)).toEqual(["create", "/c", "/a"])
  expect(drop(1, 150)).toEqual(["leave", "/a"])
  expect(drop(4, -20)).toEqual(["join", "g", "/c"])
  expect(drop(4, -75)).toEqual(["join", "g", "/c"])
  expect(drop(4, 80)).toEqual(["create", "/d", "/c"])
  expect(drop(4, 80, true)).toBeUndefined()
  expect(drop(4, 40)).toBeUndefined()
  expect(drop(4, 900)).toBeUndefined()
})

test("archiving a session while one of its subagents is on screen follows the setting", async () => {
  for (const page of ["child", "grandchild"])
    for (const [go, opened] of [
      ["previous", ["c"]],
      ["next", ["b"]],
      ["stay", []],
    ])
      for (const next of ["z", undefined])
        for (const archive of [
          async (w) => {
            w.closed(next)
            await w.answer()
          },
          async (w) => {
            await w.answer()
            w.closed(next)
          },
        ]) {
          const w = archivingWithTabs(go, page)
          await archive(w)
          expect(w.opened).toEqual(opened)
        }
})

test("a session archived elsewhere while its subagent is on screen follows the setting, even after its tab has closed", () => {
  for (const [go, opened] of [
    ["previous", ["c"]],
    ["next", ["b"]],
    ["stay", []],
  ])
    for (const leave of [() => {}, (w) => w.drift("z"), (w) => w.go("z"), (w) => w.go(undefined)]) {
      const w = workspace(go)
      w.group.items.push(item("z", 0))
      createArchive(w.ctx, w.data)
      w.go("c")
      w.go("child")
      leave(w)
      // Desktop may let go of the subagent with its tab.
      if (leave.length) delete w.family.child
      w.archived("a")
      expect(w.opened).toEqual(opened)
    }
})

test("a subagent on screen doesn't move for another session's archive, nor once its reader has gone elsewhere", async () => {
  const w = workspace("next")
  createArchive(w.ctx, w.data)
  w.go("child")
  w.archived("b")
  w.go("z")
  w.wait(5000)
  w.archived("a")
  expect(w.opened).toEqual([])
  const here = archivingWithTabs("next", "child")
  here.go("z")
  await here.answer()
  here.archived("a")
  expect(here.opened).toEqual([])
})
