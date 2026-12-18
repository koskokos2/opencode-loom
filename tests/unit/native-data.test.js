import { afterEach, expect, test } from "bun:test"
import { sessionIndex } from "../../gui/sessions"
import { createPrData } from "../../gui/pr-data"

const original = globalThis.task
afterEach(() => {
  if (original) globalThis.task = original
  else delete globalThis.task
})

function signal() {
  const callbacks = []
  return {
    Connect: (cb) => callbacks.push(cb),
    Fire: (value) => callbacks.forEach((cb) => cb(value)),
    Version: () => 0,
  }
}

function fixture() {
  const jobs = new Set()
  globalThis.task = {
    delay: (_seconds, fn) => {
      jobs.add(fn)
      return { cancel: () => jobs.delete(fn) }
    },
  }
  const tick = async () => {
    const pending = Array.from(jobs)
    jobs.clear()
    for (const fn of pending) fn()
    await Bun.sleep(0)
  }
  const events = new Map()
  const ctx = {
    CreateSignal: signal,
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Server: {
        Connected: signal(),
        IsLive: () => true,
        EncodeUri: encodeURIComponent,
        OnEvent: (name) => {
          const listener = signal()
          events.set(name, listener)
          return listener
        },
      },
      Sessions: { List: () => [], Routed: () => undefined },
      System: { Now: () => 100000 },
      Store: {
        Value: (_name, value) => {
          const Changed = signal()
          return {
            Get: () => value,
            Changed,
            Set: (next) => {
              value = next
              Changed.Fire()
            },
          }
        },
      },
    },
  }
  return { ctx, jobs, tick, events }
}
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
  ctx.services.Server.RequestAsync = (_method, path) => {
    paths.push(path)
    return replies.shift()
  }
  const index = sessionIndex(ctx, [decodeSnapshot()], () => {})
  function decodeSnapshot() {
    return { id: "cached", directory: "/work", title: "Cached", updated: 0, projectID: "work" }
  }
  await tick()
  expect(index.list().map((s) => s.id)).toEqual(["cached"])
  expect(paths[1]).toContain("cursor=p%2F2")
  events.get("session.moved").Fire()
  slow.resolve(page([session("stale")]))
  await tick()
  await tick()
  expect(index.list().map((s) => s.directory)).toEqual(["/other"])
  events.get("session.renamed").Fire({ data: { sessionID: "live" } })
  await tick()
  expect(paths.at(-1)).toBe("/api/session/live")
  expect(index.list()[0].title).toBe("Renamed")
  events.get("session.archived").Fire()
  await tick()
  expect(index.snapshot()).toEqual([])
  index.refresh()
  ctx.Disposing.Fire()
  expect(jobs.size).toBe(0)
})

function sprintFixture() {
  const env = fixture()
  const reads = []
  let visible = true
  const data = {
    groups: () => ({ groups: [] }),
    rpc: (_method, input) => {
      const request = Promise.withResolvers()
      reads.push({ ...request, input })
      return request.promise
    },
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
  reads[2].resolve({ status: "ok", tickets: [{ id: "new" }] })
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
  reads[1].resolve({ status: "ok", tickets: [{ id: "old" }] })
  await second
  expect(records.snapshot().sprint.status).toBe("unavailable")
  ctx.services.Server.Connected.Fire(true)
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
  reads[2].resolve({ status: "ok", tickets: [{ id: "new" }] })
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
