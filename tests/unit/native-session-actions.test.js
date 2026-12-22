import { afterEach, expect, mock, test } from "bun:test"
import { createArchive } from "../../gui/archive"
import { createFork } from "../../gui/fork"
import { gitEvents } from "../../gui/git-events"

mock.module("@opencode/ui", () => ({}))
const { moveTargets } = await import("../../gui/move-targets")
const { rowAt, rowHeight } = await import("../../gui/row-layout")
const { folderDrag } = await import("../../gui/folder-drag")

const original = globalThis.task
afterEach(() => {
  if (original) globalThis.task = original
  else delete globalThis.task
})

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
  const group = { path: "/app", name: "app", items: [item("a", 3), item("b", 2), item("c", 1)] }
  const RoutedChanged = signal()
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
          return { ok: true }
        },
      },
      Sessions: { Routed: () => routed, RoutedChanged, Get: () => undefined },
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
  }
  return {
    ctx,
    data,
    events,
    opened,
    requests,
    toasts,
    go: (id) => {
      routed = id && { id, serverId: "local" }
      RoutedChanged.Fire(routed)
    },
    /** Desktop delivers other events before it reports the new route. */
    drift: () => (routed = undefined),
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

test("Fork lists prompts across pages and restores the chosen one in the fork's composer", async () => {
  const jobs = []
  globalThis.task = {
    delay: (_, fn) => {
      jobs.push(fn)
      return { cancel: () => {} }
    },
  }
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
  jobs.pop()()
  expect(written).toEqual([])
  window.routed = { id: "fork", serverId: "local" }
  jobs.pop()()
  expect(written).toEqual(["First\n  prompt"])
  choice = shown[0].value
  await fork("/api/session/s", () => {})
  expect(requests.at(-1)[2]).toEqual({})
  expect(jobs).toHaveLength(0)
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

test("Git counts follow each step that touched files and each finished shell command", () => {
  const w = workspace("stay")
  const touched = []
  let all = 0
  gitEvents(w.ctx, {
    schedule: () => {},
    touch: (path) => touched.push(path),
    touchAll: () => all++,
    fetched: () => {},
  })
  const step = w.events.get("session.step.ended")
  step.Fire({ directory: "/app", data: { sessionID: "a", files: [] } })
  expect(touched).toEqual([])
  step.Fire({ directory: "/app", data: { sessionID: "a", files: ["x.ts"] } })
  step.Fire({ directory: "/lib", data: { sessionID: "a" } })
  w.events.get("session.shell.ended").Fire({ directory: "/tools", data: { sessionID: "a" } })
  expect(touched).toEqual(["/app", "/lib", "/tools"])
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
