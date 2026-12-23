import { expect, test } from "bun:test"
import { groupSessions, idleCounts, rowSelector, visibleRows } from "../../gui/model"
import { decodeSession } from "../../gui/sessions"

const local = (id, directory, updated = 0) => ({ id, directory, updated, serverId: "local", title: "Session " + id })
const pins = { local: [], global: [] }
const defaults = { limit: 5, limits: new Map(), groups: [], hidden: new Set(), unread: new Set() }
function list(model, filter = "", closed = [], settings = {}, git = new Map()) {
  const { rows, sessions } = visibleRows(model, git, new Set(closed), filter, { ...defaults, ...settings })
  return { rows, ids: sessions.map((i) => rows[i].item.id) }
}

test("resize and timer draws reuse results until the query, active session, model or idle cutoff changes", () => {
  let model = groupSessions([local("a", "/app", 1), local("b", "/app", 2)], [], [], pins)
  let cutoff = 0
  const select = rowSelector(
    {
      groups: () => model,
      unread: () => new Set(),
      held: () => undefined,
      tree: { Get: () => ({ collapsed: [] }) },
      git: new Map(),
      prefs: {
        options: () => ({ ...defaults, limit: 1 }),
        sidebar: () => ({ hideIdle: !!cutoff, cutoff, ignore: {} }),
      },
    },
    new Map(),
  )
  const before = select("", false)
  expect(before.list.sessions).toHaveLength(1)
  const popup = select("session a", true)
  expect(select("", false)).toBe(before)
  expect(select("", false, "a").list.sessions).toHaveLength(2)
  expect(select("missing", false, "a").list.sessions).toHaveLength(0)
  expect(select("session a", true)).toBe(popup)
  model = groupSessions([local("b", "/app", 2)], [], [], pins)
  expect(select("session a", true).list.sessions).toHaveLength(0)
  cutoff = 2
  expect(select("", false).list.sessions).toHaveLength(1)
  cutoff++
  expect(select("", false).list.sessions).toHaveLength(0)
  expect(select("", true).list.sessions).toHaveLength(1)
})

test("typing reaches idle sessions while a state filter opens matching folders and lifts the limit", () => {
  const model = groupSessions(
    [
      local("old", "/a", 3),
      local("current", "/a", 4),
      local("recent", "/a", 7),
      local("read", "/b", 1),
      ...Array.from({ length: 8 }, (_, i) => ({ ...local(String(i), "/c", i), busy: true })),
    ],
    [],
    [{ id: "p", directories: ["/d", "/e", "/f"] }],
    pins,
  )
  const settings = {
    hideIdle: true,
    hideEmpty: true,
    ignore: { changes: false, ahead: true },
    current: "current",
    cutoff: 5,
  }
  const git = new Map([
    ["/d", { changes: 1 }],
    ["/e", { ahead: 1 }],
  ])
  const shown = list(model, "", ["/c"], settings, git)
  expect(shown.ids).toEqual(["recent", "current"])
  expect(shown.rows.filter((row) => !row.item).map((row) => row.group.path)).toEqual(["/a", "/c", "/d"])
  expect(list(model, "read", [], settings, git).ids).toEqual(["read"])
  expect(list(model, "", ["/c"], { ...settings, only: "running" }).ids).toHaveLength(8)
  expect(list(model, "read", [], { ...settings, only: "running" }).ids).toEqual([])
})

test("filter counts use the tree's idle rules before search, collapse and session limits", () => {
  const model = groupSessions(
    [
      local("old", "/idle"),
      local("older", "/idle"),
      local("hidden", "/hidden"),
      ...["current", "pinned", "unread"].map((id) => local(id, "/" + id)),
      local("new", "/recent", 20),
      { ...local("running", "/busy"), busy: true },
      { ...local("waiting", "/waiting"), status: "waiting-question" },
    ],
    [],
    [{ id: "p", directories: ["/grouped", "/pr", "/dirty", "/ahead", "/clean"] }],
    { ...pins, local: ["pinned"] },
  )
  const git = new Map([
    ["/dirty", { changes: 1 }],
    ["/ahead", { ahead: 2 }],
  ])
  const options = {
    ...defaults,
    limit: 1,
    current: "current",
    unread: new Set(["unread"]),
    cutoff: 20,
    hidden: new Set(["/hidden"]),
    groups: [{ id: "g", members: ["/grouped"] }],
    prs: new Map([["/pr", { state: "open" }]]),
    ignore: {},
  }
  expect(idleCounts(model, git, options)).toEqual({ sessions: 2, folders: 1 })
  for (const [ignore, folders] of [
    [{}, 2],
    [{ changes: true }, 3],
    [{ ahead: true, changes: true }, 4],
  ]) {
    const settings = { ...options, hideIdle: true, ignore }
    expect(idleCounts(model, git, settings)).toEqual({ sessions: 2, folders })
    const count = (hideEmpty) => list(model, "", ["/idle"], { ...settings, hideEmpty }, git).rows.length
    expect(count(false) - count(true)).toBe(folders)
  }
})

test("native sidebar keeps identical names, subfolders and empty worktrees distinct", () => {
  const model = groupSessions(
    [
      local("a", "/one/demo/"),
      local("b", "/two/demo"),
      local("c", "/one/demo/api"),
      { ...local("remote", "/one/demo"), serverId: "other" },
      { ...local("child", "/one/demo"), parentId: "a" },
    ],
    [],
    [{ id: "p", directories: ["/one/demo", "/one/empty"] }],
    pins,
  )
  expect(model.groups).toHaveLength(4)
  expect(list(model, "", ["p\n/one/demo"]).ids).toEqual(["c", "b"])
  expect(list(model, "session a", ["p\n/one/demo"]).ids).toEqual(["a"])
  expect(list(model, "empty").rows.map((row) => row.group.path)).toEqual(["/one/empty"])
  const git = new Map([
    ["/two/demo", { head: "ba5e12345678" }],
    ["/one/demo", { branch: "feat/checkout" }],
  ])
  expect(list(model, "ba5e", [], {}, git).ids).toEqual(["b"])
  expect(list(model, "checkout", [], {}, git).ids).toEqual(["a"])
})

test("drafts, pins and the current session survive row limits without duplicate results", () => {
  const model = groupSessions(
    Array.from({ length: 10 }, (_, i) => local("s" + i, "/app", i)),
    [{ id: "draft", kind: "draft", server: "local", directory: "/app", active: true }],
    [],
    { global: ["s1"], local: ["s2"] },
  )
  const visible = list(model, "", [], { current: "s0", limit: 2 })
  expect(visible.ids).toEqual(["s1", "draft", "s2", "s9", "s8", "s0"])
  expect(visible.rows.at(-1).more).toBe(5)
  const matches = list(model, "session").ids
  expect(matches).toContain("draft")
  expect(new Set(matches)).toHaveLength(11)
  expect(matches).toHaveLength(11)
  expect(list(model, "", [], { hidden: new Set(["/app"]) }).rows).toEqual([])
})

test("Show more reports only hidden activity and allows early collapse", () => {
  const model = groupSessions(
    Array.from({ length: 7 }, (_, i) => ({
      ...local(String(i), "/app", i),
      status: i === 2 ? "waiting-permission" : "idle",
    })),
    [],
    [],
    pins,
  )
  const settings = { limit: 2, current: "0", unread: new Set(["0", "1", "6"]) }
  const tail = (limit) => list(model, "", [], { ...settings, limits: new Map([["/app", limit]]) }).rows.at(-1)
  expect(tail(2)).toMatchObject({ more: 4, hiddenWaiting: true, hiddenUnread: 1, canReduce: false })
  expect(tail(4)).toMatchObject({ more: 2, hiddenWaiting: true, canReduce: true })
  expect(tail(5)).toMatchObject({ more: 1, hiddenWaiting: false, hiddenUnread: 1, canReduce: true })
  expect(tail(6)).toMatchObject({ more: 0, hiddenWaiting: false, hiddenUnread: 0, canReduce: true })
})

test("a failed session is marked while unread, then counts as idle", () => {
  const model = groupSessions(
    [{ ...local("a", "/app", 2) }, { ...local("b", "/app", 1), status: "error" }],
    [],
    [],
    pins,
  )
  const options = { limit: 1, hideIdle: false, ignore: {} }
  const unread = new Set(["b"])
  expect(list(model, "", [], { ...options, unread }).rows.at(-1)).toMatchObject({ more: 1, hiddenFailed: true })
  expect(list(model, "", [], options).rows.at(-1)).toMatchObject({ more: 1, hiddenFailed: false })
  expect(list(model, "", [], { ...options, unread, only: "error" }).ids).toEqual(["b"])
  expect(list(model, "", [], { ...options, unread, hideIdle: true }).ids).toEqual(["b"])
  expect(list(model, "", [], { ...options, hideIdle: true }).ids).toEqual([])
})

test("group search opens collapsed members and status order matches keyboard order", () => {
  const model = groupSessions([local("old", "/a"), local("latest", "/a", 20), local("other", "/b", 10)], [], [], pins)
  const options = {
    groups: [{ id: "g", name: "Storefront", members: ["/a", "/b"], created: 1 }],
    byStatus: true,
    unread: new Set(["old"]),
  }
  const closed = ["group\ng", "/b"]
  expect(list(model, "", closed, options).ids).toEqual([])
  expect(list(model, "store", closed, options).ids).toEqual(["old", "latest", "other"])
  expect(list(model, "", [], { ...options, recent: true }).ids).toEqual(["latest", "other", "old"])
})

test("an exact PR number finds the checkout even with a duplicate branch and keeps an idle open PR visible", () => {
  const model = groupSessions([local("a", "/a"), local("b", "/b")], [], [], pins)
  const git = new Map([
    ["/a", { branch: "test" }],
    ["/b", { branch: "test" }],
  ])
  const prs = new Map([
    ["/a", { number: 17, state: "open" }],
    ["/b", { number: 170, state: "merged" }],
  ])
  const options = { prs, hideEmpty: true, hideIdle: true, ignore: {} }
  expect(list(model, "#17", ["/a"], options, git).ids).toEqual(["a"])
  expect(list(model, "#1", [], options, git).ids).toEqual([])
  expect(list(model, "", [], options, git).rows.map((row) => row.group.path)).toEqual(["/a"])
  expect(list(model, "#170", [], { ...options, recent: true }, git).ids).toEqual(["b"])
})

test("session index ignores children and archives, uses activity time, and rejects missing identity", () => {
  const session = {
    id: "s",
    projectID: "p",
    location: { directory: "/work" },
    time: { updated: 500, created: 10, busy: 20, idle: 30, viewed: 40 },
  }
  expect(decodeSession(session)).toMatchObject({ updated: 30, idle: 30, busy: 20, viewed: 40, directory: "/work" })
  expect(decodeSession({ ...session, parentID: "parent" })).toBeUndefined()
  expect(decodeSession({ ...session, time: { archived: 1 } })).toBeUndefined()
  expect(() => decodeSession({ ...session, id: undefined })).toThrow()
})

test("folders sort by name the way people count, ignoring case", () => {
  const paths = ["/w/app-10", "/w/Zebra", "/w/app-2", "/w/apple", "/w/App-1", "/b/app-2"]
  const model = groupSessions([], [], [{ id: "p", directories: paths }], pins)
  expect(model.groups.map((group) => group.path)).toEqual([
    "/w/App-1",
    "/b/app-2",
    "/w/app-2",
    "/w/app-10",
    "/w/apple",
    "/w/Zebra",
  ])
})

test("status order applies within pins, ranks unread work that restarts as running and holds the open session", () => {
  const model = groupSessions(
    [
      local("read", "/app", 9),
      { ...local("restarted", "/app", 8), busy: true },
      local("unread", "/app", 1),
      { ...local("waiting", "/app", 2), status: "waiting-question" },
      local("pin", "/app", 7),
      { ...local("pin-waiting", "/app", 3), status: "waiting-question" },
    ],
    [],
    [],
    { local: ["pin", "pin-waiting"], global: [] },
  )
  const options = { byStatus: true, limit: 0, unread: new Set(["unread", "restarted"]) }
  const order = ["pin-waiting", "pin", "waiting", "unread", "restarted", "read"]
  expect(list(model, "", [], options).ids).toEqual(order)
  // Opening a session reads it. It keeps the place it was opened from.
  const opened = { ...options, unread: new Set(["restarted"]), held: { id: "unread", rank: 1 } }
  expect(list(model, "", [], opened).ids).toEqual(order)
  expect(list(model, "", [], { ...opened, held: undefined }).ids.at(-1)).toBe("unread")
})

test("search arrows reach folders and rows know their group", () => {
  const model = groupSessions([local("a", "/shop"), local("b", "/tools")], [], [], pins)
  const groups = [{ id: "g", name: "Storefront", color: "cyan", members: ["/shop"], created: 1 }]
  const { rows, targets } = visibleRows(model, new Map(), new Set(), "o", { ...defaults, groups })
  expect(targets.map((i) => rows[i].key)).toEqual(["dir-/shop", "session-a", "dir-/tools", "session-b"])
  expect(rows.map((row) => row.member)).toEqual([undefined, "g", "g", undefined, undefined])
})
