import { afterEach, expect, test } from "bun:test"
import { observeActivity } from "../../src/agent-activity"
import { trackAgents } from "../../gui/track-agents"

const original = globalThis.task
afterEach(() => {
  if (original) globalThis.task = original
  else delete globalThis.task
})

function send(log, sessionID, name, id, input, options = {}) {
  const data = { sessionID, id, assistantMessageID: "step" }
  const event = (kind, fields) =>
    log.receive(
      "session.tool." + kind,
      { ...data, ...fields },
      options.root ?? sessionID,
      options.dir ?? "/work",
      options.now ?? 100,
    )
  event("input.started", { name })
  event("called", { input })
  event(options.fail ? "failed" : "success", { executed: false, ...options.result })
}

test("local writes count once per root and expire ten minutes after the older edit", () => {
  const log = observeActivity()
  const locations = new Map([
    ["one", "/work"],
    ["two", "/work"],
    ["three", "/other"],
  ])
  const input = { path: "/work/test.txt" }
  const result = { metadata: { diff: "@@ -7 +7 @@\n-old\n+new" } }
  send(log, "one", "write", "a", input, { result })
  send(log, "child", "edit", "b", input, { root: "one", result })
  send(log, "two", "read", "c", input)
  send(log, "two", "edit", "d", input, { fail: true })
  send(log, "two", "write", "e", input, { result: { executed: true } })
  send(log, "three", "write", "f", { path: "test.txt" }, { dir: "/other" })
  expect(log.conflicts(100, locations)).toEqual([])
  send(log, "two", "apply_patch", "g", { patchText: "*** Update File: test.txt" }, { now: 200, result })
  send(log, "one", "write", "a", input, { now: 400, result })
  expect(log.conflicts(600100, locations)).toMatchObject([{ file: "test.txt", shared: [7] }])
  expect(log.conflicts(600101, locations)).toEqual([])
  send(log, "one", "write", "next", input, { now: 600110, result })
  expect(log.conflicts(600120, locations)).toHaveLength(1)
  locations.set("one", "/other")
  expect(log.conflicts(600130, locations)).toEqual([])
})

test("a terminal event preceding its tool and a delivered prompt preceding enqueue cannot restart work", () => {
  const log = observeActivity()
  const payload = { sessionID: "s", id: "tool", assistantMessageID: "step", inboxID: "queued", item: { type: "user" } }
  for (const type of ["inbox.delivered", "inbox.enqueued", "tool.failed", "tool.input.started"])
    log.receive("session." + type, { ...payload, name: "edit" }, "s", "/work", 100)
  expect(log.tools("s")).toEqual([])
  expect(log.queued().size).toBe(0)
  for (const type of ["synthetic", "move", "user"])
    log.receive("session.inbox.enqueued", { ...payload, inboxID: type, item: { type } }, type, "/work", 101)
  expect([...log.queued()]).toEqual(["user"])
  log.receive("session.inbox.cancelled", { ...payload, inboxID: "user" }, "user", "/work", 102)
  expect(log.queued().size).toBe(0)
})

test("preview keeps bounded summaries without storing command text, output or duplicate usage", () => {
  const log = observeActivity()
  send(log, "s", "todowrite", "todo", { todos: [{ content: "Verify", status: "completed" }, null] })
  send(log, "s", "shell", "run", { command: "bun test secret" }, { result: { metadata: { exit: 1 } } })
  send(log, "s", "shell", "again", { command: "bun test secret" }, { fail: true })
  expect(log.run("s")).toMatchObject({ tasks: ["✓ Verify"], tests: [{ ok: false }, { ok: false }], failures: 2 })
  expect(log.run("s").tokens).toBeUndefined()
  const step = {
    sessionID: "s",
    assistantMessageID: "step",
    tokens: { input: 10, output: 4 },
    cost: 0.02,
    files: ["one", "one", null],
  }
  for (let i = 0; i < 2; i++) log.receive("session.step.ended", step, "s", "/work", 120)
  expect(log.run("s")).toMatchObject({ cost: 0.02, tokens: 14, files: [{ path: "one" }] })
  expect(JSON.stringify(log.run("s"))).not.toContain("secret")
  log.reset("s")
  expect(log.run("s")).toBeUndefined()
  for (let i = 0; i < 101; i++) send(log, String(i), "read", "r", {})
  expect(log.run("0")).toBeUndefined()
})

test("one clock spans subagent handoff and a queued prompt, and stops on disposal", () => {
  const handlers = new Map()
  const jobs = new Set()
  globalThis.task = {
    delay: (_, job) => {
      jobs.add(job)
      return { cancel: () => jobs.delete(job) }
    },
  }
  let now = 10000
  let dispose
  const tracker = trackAgents(
    {
      CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }),
      Disposing: { Connect: (cb) => (dispose = cb) },
      services: {
        Sessions: { Get: () => undefined },
        System: { Now: () => now },
        Server: { OnEvent: (type) => ({ Connect: (cb) => handlers.set(type, cb) }), Connected: { Connect: () => {} } },
      },
    },
    () => {},
  )
  const s = Object.freeze({ id: "s", busy: false })
  const child = { id: "child", parentId: "s", busy: true, status: "waiting-permission" }
  tracker.aggregate([{ ...s, busy: true, started: 5000 }])
  tracker.clockVersion()
  tracker.clockVersion()
  expect(jobs.size).toBe(1)
  const [tick] = jobs
  jobs.clear()
  tick()
  expect(jobs.size).toBe(0)
  now += 1000
  tracker.aggregate([s])
  now += 1500
  expect(tracker.aggregate([s, child])[0]).toMatchObject({ busy: true, status: "waiting-permission" })
  expect(tracker.elapsed("s")).toBe("7s")
  const event = (type) =>
    handlers.get("session.inbox.")({
      type: "session.inbox." + type,
      data: { sessionID: "s", inboxID: "q", item: { type: "user" } },
    })
  event("enqueued")
  now += 5000
  expect(tracker.aggregate([s])[0].busy).toBe(true)
  event("delivered")
  tracker.aggregate([s])
  now += 1999
  expect(tracker.aggregate([s])[0].busy).toBe(true)
  now++
  expect(tracker.aggregate([s])[0].busy).toBe(false)
  expect(tracker.elapsed("s")).toBe("")
  tracker.aggregate([{ ...s, busy: true }])
  tracker.clockVersion()
  dispose()
  expect(jobs.size).toBe(0)
})
