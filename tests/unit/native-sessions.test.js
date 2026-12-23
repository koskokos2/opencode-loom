import { afterEach, beforeEach, expect, test } from "bun:test"
import { sessionIndex } from "../../gui/sessions"
import { asRequest, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

test("a run that fails in the background becomes unread, and viewing it clears that", async () => {
  const events = new Map()
  let row = {
    id: "s",
    title: "Fix checkout",
    projectID: "work",
    location: { directory: "/work" },
    time: { created: 1 },
  }
  const ctx = {
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Servers: { Current: () => "local" },
      Sessions: { List: () => [], Routed: () => undefined },
      Server: {
        Connected: signal(),
        IsLive: () => true,
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          events.set(name, signal())
          return events.get(name)
        },
        RequestAsync: async (_method, path) => ({
          ok: true,
          json: path.startsWith("/api/session?") ? { data: [row], cursor: {} } : { data: row },
        }),
      },
    },
  }
  const index = sessionIndex(ctx, [], () => {})
  const receive = async (type, time, outcome) => {
    row = { ...row, outcome, time: { ...row.time, ...time } }
    events.get("session." + type).Fire({ data: { sessionID: "s" } })
    await timers.settle()
    return { status: index.list()[0].status, unread: index.unread().has("s") }
  }
  await timers.settle()
  expect(index.unread().size).toBe(0)
  expect(await receive("execution.failed", { busy: 2, idle: 3 }, "failed")).toEqual({ status: "error", unread: true })
  expect((await receive("viewed", { viewed: 3 }, "failed")).unread).toBe(false)
  expect(await receive("execution.interrupted", { busy: 4, idle: 5 }, "interrupted")).toEqual({
    status: undefined,
    unread: true,
  })
})

/** A server with `total` sessions, of which Desktop has `visited` some. */
function crowd(total, visited) {
  const events = new Map()
  const row = (id) => ({ id, title: id, projectID: "work", location: { directory: "/work" }, time: { created: 1 } })
  const rows = new Map(Array.from({ length: total }, (_, i) => ["s" + i, row("s" + i)]))
  const requests = []
  const state = { fails: () => false }
  const ctx = {
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Servers: { Current: () => "local" },
      Sessions: {
        List: () => visited.map((id) => ({ id, title: id, directory: "/work", serverId: "local", status: "idle" })),
        Routed: () => undefined,
      },
      Server: {
        Connected: signal(),
        IsLive: () => true,
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          events.set(name, signal())
          return events.get(name)
        },
        RequestAsync: asRequest(async (_method, path) => {
          requests.push(path)
          if (state.fails(path)) return { ok: false, status: 500 }
          if (!path.startsWith("/api/session?")) {
            const data = rows.get(path.split("/").at(-1))
            return data ? { ok: true, status: 200, json: { data } } : { ok: false, status: 404 }
          }
          const start = Number(new URLSearchParams(path.split("?")[1]).get("cursor") || 0)
          const active = Array.from(rows.values()).filter((entry) => !entry.time.archived)
          const next = start + 100 < active.length ? String(start + 100) : undefined
          return { ok: true, status: 200, json: { data: active.slice(start, start + 100), cursor: { next } } }
        }),
      },
    },
  }
  const index = sessionIndex(ctx, [], () => {})
  return {
    ctx,
    index,
    requests,
    state,
    shows: (id) => index.list().some((entry) => entry.id === id),
    fire: (type, id) => events.get("session." + type).Fire({ data: { sessionID: id } }),
    connect: () => events.get("server.connected").Fire({}),
    remove: (id) => rows.delete(id),
    archive: (id, archived = 5) => {
      rows.set(id, { ...row(id), time: { created: 1, archived } })
    },
  }
}

test("archived sessions Desktop still knows stay out of a long list, and unarchived ones return", async () => {
  const { ctx, index, requests, shows, fire, archive, connect } = crowd(450, ["s3", "s420", "s430"])
  archive("s430")
  await timers.settle()
  index.list()
  await timers.settle()
  expect([shows("s3"), shows("s420"), shows("s430")]).toEqual([true, true, false])

  requests.length = 0
  for (let i = 0; i < 3; i++) {
    index.refresh()
    index.list()
    await timers.settle()
  }
  expect(shows("s420")).toBe(true)
  expect(requests.filter((path) => !path.includes("?"))).toEqual([])

  for (const id of ["s3", "s420"]) {
    archive(id)
    fire("archived", id)
    expect(shows(id)).toBe(false)
    await timers.settle()
    expect(shows(id)).toBe(false)
  }
  for (const id of ["s420", "s430"]) {
    archive(id, null)
    fire("unarchived", id)
    index.list()
  }
  await timers.settle()
  index.list()
  await timers.settle()
  expect([shows("s420"), shows("s430")]).toEqual([true, true])

  // Archived while the connection was down.
  archive("s420")
  requests.length = 0
  // The window moved to another server and back.
  ctx.services.Server.Connected.Fire(true)
  await timers.settle()
  expect(requests).toEqual([])
  ctx.services.Servers.Current = () => "remote"
  connect()
  await timers.settle()
  expect(shows("s420")).toBe(false)
})

test("a failed list is read again by itself, and an update to another session doesn't hide the failure", async () => {
  const { index, state, shows, fire, archive } = crowd(2, [])
  await timers.settle()
  state.fails = (path) => path.includes("?")
  archive("new", null)
  fire("created", "new")
  timers.step()
  await new Promise((resolve) => setImmediate(resolve))
  fire("renamed", "s0")
  timers.step()
  await new Promise((resolve) => setImmediate(resolve))
  expect([shows("new"), index.error(), index.complete()]).toEqual([false, "Could not refresh sessions", false])
  state.fails = () => false
  await timers.settle()
  expect([shows("new"), index.error(), index.complete()]).toEqual([true, "", true])
})

test("a failed update to one session is tried again, and a deleted session goes without an error", async () => {
  const { index, requests, state, fire } = crowd(3, [])
  await timers.settle()
  state.fails = (path) => path.endsWith("/s1")
  requests.length = 0
  for (const id of ["s0", "s1", "s2"]) fire("renamed", id)
  timers.step()
  await new Promise((resolve) => setImmediate(resolve))
  expect(index.complete()).toBe(false)
  state.fails = () => false
  await timers.settle()
  expect(requests.map((path) => path.split("/").at(-1))).toEqual(["s0", "s1", "s1", "s2"])
  expect(index.complete()).toBe(true)
})

test("an older session deleted while events couldn't arrive goes without an error", async () => {
  const { index, requests, shows, connect, remove } = crowd(450, ["s420"])
  await timers.settle()
  index.list()
  await timers.settle()
  expect(shows("s420")).toBe(true)
  remove("s420")
  connect()
  await timers.settle()
  expect([shows("s420"), index.error()]).toEqual([false, ""])
  requests.length = 0
  await timers.settle()
  expect(requests).toEqual([])
})
