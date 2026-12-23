import { afterEach, beforeEach, expect, test } from "bun:test"
import { trackAgents } from "../../gui/track-agents"
import { status } from "../../gui/session-order"
import { asRequest, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

const busy = Object.freeze({ id: "s", directory: "/work", status: "busy", busy: true })
const child = Object.freeze({ ...busy, id: "child", parentId: "s" })
const listed = (...data) => ({ ok: true, status: 200, json: { data } })

function tracker({ current = "remote" } = {}) {
  /** Answers a request in place of the lists below. @type {(path: string) => Promise<unknown>} */
  const reply = async () => undefined
  const state = { current, now: 1000, permissions: [], forms: [], reply, sessions: {} }
  const events = new Map()
  const connected = signal()
  const requests = []
  let redraws = 0
  const agents = trackAgents(
    {
      CreateSignal: signal,
      Disposing: signal(),
      services: {
        Sessions: { Get: (id) => (id === "s" || id === "child" ? {} : undefined) },
        Servers: { Current: () => state.current },
        System: { Now: () => state.now },
        Server: {
          Connected: connected,
          IsLive: () => true,
          EncodeUri: encodeURIComponent,
          OnEvent: (name) => {
            if (!events.has(name)) events.set(name, signal())
            return events.get(name)
          },
          RequestAsync: asRequest(async (_method, path, _body, { server }) => {
            if (path.startsWith("/api/experimental/job")) return listed()
            requests.push(server + " " + path)
            const answer = await state.reply(path)
            if (answer) return answer
            if (path.startsWith("/api/session/"))
              return { ok: true, status: 200, json: { data: state.sessions[path.split("/").at(-1)] } }
            return listed(...(path.startsWith("/api/form") ? state.forms : state.permissions))
          }),
        },
      },
    },
    () => redraws++,
  )
  return {
    agents,
    state,
    connected,
    requests,
    redraws: () => redraws,
    // Desktop puts an event's folder inside its payload.
    fire: (name, data, directory = "/work", type = name) =>
      events.get(name).Fire({ type, data: { ...data, eventLocation: { directory } }, serverId: "local" }),
    shown: (...rows) => status(agents.aggregate(rows.length ? rows : [busy])[0], new Set()),
  }
}

test("a question asked before the window moved to another server shows as waiting until it's answered", async () => {
  const { state, shown, requests, fire } = tracker()
  state.forms = [{ id: "form", sessionID: "s" }]
  expect(shown()).toBe("running")
  await timers.settle()
  expect(shown()).toBe("waiting")
  expect(requests).toEqual([
    "local /api/permission/request?location%5Bdirectory%5D=%2Fwork",
    "local /api/form?location%5Bdirectory%5D=%2Fwork",
  ])
  fire("form.replied", { id: "form", sessionID: "s" })
  expect(shown()).toBe("running")
  await timers.settle()
  expect(requests).toHaveLength(2)
})

test("a permission counts only after its delay, so one Desktop accepts by itself never shows", async () => {
  const { state, shown, fire } = tracker()
  shown()
  await timers.settle()
  fire("permission.asked", { id: "one", sessionID: "s" })
  expect(shown()).toBe("running")
  state.now += 500
  fire("permission.replied", { requestID: "one", sessionID: "s" })
  expect(shown()).toBe("running")
  fire("permission.asked", { id: "two", sessionID: "s" })
  state.now += 1000
  expect(shown()).toBe("running")
  state.now += 1200
  expect(shown()).toBe("waiting")
})

test("a subagent's request marks its root session, listed by Desktop or not", async () => {
  const { agents, state, shown, fire } = tracker()
  shown(busy, child)
  await timers.settle()
  fire("form.created", { form: { id: "form", sessionID: "child" } })
  expect(shown(busy, child)).toBe("waiting")
  expect(agents.children.get("s").map((s) => s.status)).toEqual(["waiting-question"])
  fire("form.cancelled", { id: "form", sessionID: "child" })
  expect(shown(busy, child)).toBe("running")

  state.sessions = { deep: { id: "deep", parentID: "middle" }, middle: { id: "middle", parentID: "s" } }
  fire("form.created", { form: { id: "nested", sessionID: "deep" } })
  await timers.settle()
  expect(shown()).toBe("waiting")
})

test("a stopped, restarted, archived or reloaded session isn't left waiting", async () => {
  const { state, shown, fire } = tracker()
  shown()
  await timers.settle()
  for (const [event, data] of [
    ["session.execution.interrupted", { sessionID: "s" }],
    ["session.execution.started", { sessionID: "s" }],
    ["session.archived", { sessionID: "s" }],
    ["session.deleted", { sessionID: "s" }],
    ["location.shutdown", {}],
  ]) {
    fire("form.created", { form: { id: event, sessionID: "s" } })
    expect(shown()).toBe("waiting")
    fire(event, data)
    expect(shown()).toBe("running")
  }
  // The end of a run can go unheard while the local server restarts.
  fire("form.created", { form: { id: "last", sessionID: "s" } })
  shown({ ...busy, status: "idle", busy: false })
  state.now += 2000
  expect(shown({ ...busy, status: "idle", busy: false })).toBeUndefined()
})

test("an answer given while the list loads isn't undone by the older list", async () => {
  const { state, shown, fire } = tracker()
  let answer
  state.reply = (path) =>
    path.startsWith("/api/form") ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(listed())
  shown()
  fire("form.replied", { id: "form", sessionID: "s" })
  answer(listed({ id: "form", sessionID: "s" }))
  await timers.settle()
  expect(shown()).toBe("running")
})

test("the same goes on the local server, where Desktop's own waiting status stands", async () => {
  const { shown, fire, state, connected } = tracker({ current: "local" })
  expect(shown({ ...busy, status: "waiting-question" })).toBe("waiting")
  state.forms = [{ id: "form", sessionID: "s" }]
  connected.Fire(false)
  fire("server.connected", {})
  shown()
  await timers.settle()
  expect(shown()).toBe("waiting")
  fire("form.replied", { id: "form", sessionID: "s" })
  expect(shown()).toBe("running")
  fire("server.connected", {})
  shown()
  await timers.settle()
  expect(shown()).toBe("waiting")
})

test("a failed read is tried again, but not on a server without these lists", async () => {
  const { state, shown, requests } = tracker()
  const replies = [
    { ok: false, status: 0 },
    { ok: false, status: 500 },
  ]
  state.reply = async (path) => replies.shift() || listed(...(path.startsWith("/api/form") ? state.forms : []))
  state.forms = [{ id: "form", sessionID: "s" }]
  shown()
  await new Promise((resolve) => setImmediate(resolve))
  expect(shown()).toBe("running")
  timers.step()
  shown()
  await timers.settle()
  expect(shown()).toBe("waiting")
  expect(requests).toHaveLength(4)

  const older = tracker()
  older.state.reply = async () => ({ ok: false, status: 404 })
  for (let i = 0; i < 4; i++) {
    older.shown()
    await timers.settle()
  }
  expect(older.requests).toHaveLength(2)
})

test("reloading another folder leaves a waiting session and its list alone", async () => {
  const { state, shown, requests, fire } = tracker()
  shown()
  await timers.settle()
  fire("permission.asked", { id: "one", sessionID: "s" })
  shown()
  state.now += 1200
  expect(shown()).toBe("waiting")
  fire("location.shutdown", {}, "/other")
  expect(shown()).toBe("waiting")
  expect(requests).toHaveLength(2)
  fire("location.shutdown", {})
  expect(shown()).toBe("running")
  expect(requests).toHaveLength(4)
})

test("moving the window between servers keeps waiting marks, and a local restart behind it reads them again", async () => {
  const { state, shown, requests, connected, fire } = tracker({ current: "local" })
  state.permissions = [{ id: "one", sessionID: "s" }]
  shown()
  await timers.settle()
  shown()
  state.now += 1200
  expect(shown()).toBe("waiting")
  state.current = "remote"
  connected.Fire(true)
  expect(shown()).toBe("waiting")
  connected.Fire(false)
  expect(shown()).toBe("waiting")
  expect(requests).toHaveLength(2)
  // Answered while the local server's events couldn't arrive.
  state.permissions = []
  fire("server.connected", {})
  shown()
  await timers.settle()
  expect(shown()).toBe("running")
  expect(requests).toHaveLength(4)
})

test("a failed parent lookup is tried again while the request is open", async () => {
  const { state, shown, requests, fire } = tracker()
  shown()
  await timers.settle()
  const lookups = () => requests.filter((request) => request.includes("/api/session/"))
  state.sessions = { deep: { id: "deep", parentID: "middle" }, middle: { id: "middle", parentID: "s" } }
  let failures = 2
  state.reply = async (path) => (path.endsWith("/middle") && failures-- > 0 ? { ok: false, status: 0 } : undefined)
  fire("form.created", { form: { id: "form", sessionID: "deep" } })
  await new Promise((resolve) => setImmediate(resolve))
  expect(shown()).toBe("running")
  await timers.settle()
  expect(shown()).toBe("waiting")
  expect(lookups().map((request) => request.split("/").at(-1))).toEqual(["deep", "middle", "middle", "middle"])

  const answered = tracker()
  answered.state.reply = async (path) => (path.startsWith("/api/session/") ? { ok: false, status: 0 } : undefined)
  answered.fire("form.created", { form: { id: "form", sessionID: "deep" } })
  await new Promise((resolve) => setImmediate(resolve))
  answered.fire("form.replied", { id: "form", sessionID: "deep" })
  await timers.settle()
  expect(answered.requests).toHaveLength(1)
  expect(timers.waiting.size).toBe(0)
})

test("a session the server no longer has isn't looked up again", async () => {
  const { state, requests, fire } = tracker()
  state.reply = async () => ({ ok: false, status: 404 })
  fire("form.created", { form: { id: "form", sessionID: "gone" } })
  await timers.settle()
  expect(requests).toHaveLength(1)
})

test("a request cancelled by a reload doesn't return with a read that began before it", async () => {
  const { state, shown, fire, requests } = tracker()
  const late = Promise.withResolvers()
  state.reply = async (path) => (path.startsWith("/api/form") ? late.promise : undefined)
  expect(shown()).toBe("running")
  fire("location.shutdown", {})
  state.reply = async () => undefined
  late.resolve(listed({ id: "form", sessionID: "s" }))
  await timers.settle()
  expect(shown()).toBe("running")
  await timers.settle()
  expect(shown()).toBe("running")
  // The folder was read again, and what it asks since then still shows.
  expect(requests.filter((path) => path.includes("/api/form"))).toHaveLength(2)
  fire("form.created", { form: { id: "next", sessionID: "s" } })
  expect(shown()).toBe("waiting")
})

test("a prompt still queued when the local server restarts doesn't keep its session running", async () => {
  const { agents, state, fire } = tracker()
  const idle = { ...busy, status: "idle", busy: false }
  const running = () => !!agents.aggregate([idle])[0].busy
  fire("session.inbox.", { sessionID: "s", inboxID: "q", item: { type: "user" } }, "/work", "session.inbox.enqueued")
  expect(running()).toBe(true)
  fire("server.connected", {})
  state.now += 10_000
  expect(running()).toBe(false)
})
