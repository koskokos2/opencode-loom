import { afterEach, beforeEach, expect, test } from "bun:test"
import { trackAgents } from "../../gui/track-agents"
import { status } from "../../gui/session-order"
import { busyInside } from "../../gui/git-model"
import { asRequest, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

const settle = () => new Promise((resolve) => setImmediate(resolve))
const job = (id, sessionID, state = "running") => ({ id, sessionID, kind: "shell", status: state })

function tracker(replies, current = () => "local") {
  const events = new Map()
  const connected = signal()
  let redraws = 0
  const agents = trackAgents(
    {
      CreateSignal: signal,
      Disposing: signal(),
      services: {
        Sessions: { Get: () => undefined },
        Servers: { Current: current },
        System: { Now: () => 1000 },
        Server: {
          Connected: connected,
          IsLive: () => true,
          OnEvent: (name) => {
            if (!events.has(name)) events.set(name, signal())
            return events.get(name)
          },
          RequestAsync: asRequest(async (_method, path) => (path === "/api/info" ? { ok: false } : replies.shift()())),
        },
      },
    },
    () => redraws++,
  )
  return {
    agents,
    connected,
    reconnect: () => events.get("server.connected").Fire({ type: "server.connected", data: {}, serverId: "local" }),
    redraws: () => redraws,
    update: (info) => events.get("experimental.job.updated").Fire({ data: { info } }),
    shown: (rows, unread = []) => status(agents.aggregate(rows)[0], new Set(unread)),
  }
}
const listed = (...data) => Promise.resolve({ ok: true, json: { data } })
const idle = Object.freeze({ id: "s", directory: "/work", status: "idle", busy: false })

test("a session shows as running until its background command ends", async () => {
  const { update, shown, redraws } = tracker([() => listed()])
  await settle()
  expect(shown([idle])).toBeUndefined()
  update(job("a", "s"))
  expect(shown([idle])).toBe("running")
  const before = redraws()
  update({ ...job("a", "s"), progress: { progress: 0.5 } })
  expect(redraws()).toBe(before)
  update(job("b", "s"))
  update(job("a", "s", "completed"))
  expect(shown([idle])).toBe("running")
  update(job("b", "s", "cancelled"))
  expect(shown([idle])).toBeUndefined()
})

test("commands already running at startup count, and a late list doesn't revive one that ended", async () => {
  let reply
  const { update, shown } = tracker([() => new Promise((resolve) => (reply = resolve))])
  update(job("ended", "s", "completed"))
  reply(await listed(job("ended", "s"), job("kept", "other")))
  await settle()
  expect(shown([idle])).toBeUndefined()
  expect(shown([{ ...idle, id: "other" }])).toBe("running")
})

test("a subagent's background command shows on the session that started it", async () => {
  const { shown } = tracker([() => listed(job("a", "child"))])
  await settle()
  expect(shown([idle, { ...idle, id: "child", parentId: "s" }])).toBe("running")
})

test("a server left running doesn't hide unread, failed or waiting sessions", async () => {
  const { shown } = tracker([() => listed(job("a", "s"))])
  await settle()
  expect(shown([idle], ["s"])).toBe("unread")
  expect(shown([{ ...idle, status: "error" }], ["s"])).toBe("error")
  expect(shown([{ ...idle, status: "error" }])).toBe("running")
  expect(shown([{ ...idle, status: "waiting-question" }])).toBe("waiting")
})

test("a background command doesn't count as an agent working in the folder", async () => {
  const { agents } = tracker([() => listed(job("a", "s"))])
  await settle()
  const rows = agents.aggregate([idle])
  expect(rows[0].background).toBe(true)
  expect(busyInside("/work", [{ directories: ["/work"] }], rows, new Set(agents.running.keys()))).toBe(false)
})

test("reconnecting reads the running commands again, and an older server without them is fine", async () => {
  const { shown, connected, reconnect } = tracker([
    () => listed(job("a", "s")),
    () => Promise.resolve({ ok: false, status: 404 }),
    () => listed(job("b", "s")),
  ])
  await settle()
  connected.Fire(false)
  await timers.outlast()
  expect(shown([idle])).toBeUndefined()
  reconnect()
  await settle()
  expect(shown([idle])).toBeUndefined()
  reconnect()
  await settle()
  expect(shown([idle])).toBe("running")
})

test("a command lost in a local restart ends while the window works with another server", async () => {
  let current = "local"
  const replies = [() => listed(job("a", "s")), () => listed()]
  const { shown, connected, reconnect } = tracker(replies, () => current)
  await settle()
  current = "remote"
  connected.Fire(true)
  connected.Fire(false)
  await settle()
  expect(shown([idle])).toBe("running")
  expect(replies).toHaveLength(1)
  reconnect()
  await settle()
  expect(shown([idle])).toBeUndefined()
})

test("a failed first read is tried again until it works, but not on an older server or after a disconnect", async () => {
  const failed = () => Promise.resolve({ ok: false, status: 0 })
  const replies = [failed, () => Promise.reject(new Error("Offline")), () => listed(job("a", "s"))]
  const { shown } = tracker(replies)
  await settle()
  expect(shown([idle])).toBeUndefined()
  await timers.settle()
  expect(shown([idle])).toBe("running")

  const older = [() => Promise.resolve({ ok: false, status: 404 }), () => listed(job("a", "s"))]
  tracker(older)
  await timers.settle()
  expect(older).toHaveLength(1)

  const offline = [failed, () => listed(job("a", "s"))]
  const { connected } = tracker(offline)
  await settle()
  connected.Fire(false)
  await timers.outlast()
  await timers.settle()
  expect(offline).toHaveLength(1)
})

test("a brief drop keeps a background command's running mark", async () => {
  const replies = [() => listed(job("a", "s"))]
  const { connected, shown } = tracker(replies)
  await settle()
  connected.Fire(false)
  expect(shown([idle])).toBe("running")
  connected.Fire(true)
  await timers.settle()
  expect(shown([idle])).toBe("running")
})

test("a command whose end was never reported stops showing as running, without a disconnect", async () => {
  const replies = [() => listed(), () => listed(job("a", "s")), () => Promise.resolve({ ok: false }), () => listed()]
  const { shown, update } = tracker(replies)
  await settle()
  expect(timers.waiting.size).toBe(0)
  update(job("a", "s"))
  for (const left of [2, 1]) {
    timers.step()
    await settle()
    expect(replies).toHaveLength(left)
    expect(shown([idle])).toBe("running")
  }
  timers.step()
  await settle()
  expect(shown([idle])).toBeUndefined()
  expect(timers.waiting.size).toBe(0)
})
