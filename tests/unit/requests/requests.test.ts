import { expect, test } from "bun:test"
import { createScheduler, createShared } from "../../support/seams"

type Deferred = { promise: Promise<string>; resolve: (value: string) => void; reject: (cause: Error) => void }
const deferred = (): Deferred => {
  let resolve!: Deferred["resolve"]
  let reject!: Deferred["reject"]
  const promise = new Promise<string>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test("callers asking for one key share its request", async () => {
  const shared = createShared<string>()
  const calls: Deferred[] = []
  const task = () => {
    const call = deferred()
    calls.push(call)
    return call.promise
  }
  const a = shared.run("pr", task)
  const b = shared.run("pr", task)
  const other = shared.run("other", task)
  expect(calls).toHaveLength(2)
  calls[0].resolve("one")
  calls[1].resolve("two")
  expect(await a).toBe("one")
  expect(await b).toBe("one")
  expect(await other).toBe("two")
  expect(shared.running("pr")).toBe(false)
})

test("a failed request isn't kept and the next ask starts over", async () => {
  const shared = createShared<string>()
  const failing = shared.run("pr", () => Promise.reject(new Error("offline")))
  await expect(failing).rejects.toThrow("offline")
  expect(await shared.run("pr", async () => "back")).toBe("back")
  expect(
    await shared
      .run("thrown", () => {
        throw new Error("sync")
      })
      .catch((cause) => cause.message),
  ).toBe("sync")
})

test("fresh callers wait for the running request and share one follow-up", async () => {
  const shared = createShared<string>()
  const calls: Deferred[] = []
  const task = () => {
    const call = deferred()
    calls.push(call)
    return call.promise
  }
  const first = shared.run("pr", task)
  const fresh1 = shared.run("pr", task, { fresh: true })
  const fresh2 = shared.run("pr", task, { fresh: true })
  expect(calls).toHaveLength(1)
  calls[0].reject(new Error("stale"))
  await first.catch(() => undefined)
  await tick()
  expect(calls).toHaveLength(2)
  calls[1].resolve("new")
  expect(await fresh1).toBe("new")
  expect(await fresh2).toBe("new")
  // Fresh with nothing running starts at once.
  const alone = shared.run("pr", async () => "alone", { fresh: true })
  expect(await alone).toBe("alone")
})

const tracked = () => {
  const started: string[] = []
  const pending = new Map<string, Deferred>()
  const task = (name: string) => () => {
    started.push(name)
    const call = deferred()
    pending.set(name, call)
    return call.promise
  }
  const finish = async (name: string, value = name) => {
    pending.get(name)!.resolve(value)
    await tick()
  }
  return { started, task, finish }
}

test("runs at most the limit at once, interactive first, background under its own cap", async () => {
  const scheduler = createScheduler({ limit: 3, onWait() {} })
  const { started, task, finish } = tracked()
  const jobs = [
    scheduler.schedule("background", task("bg1")),
    scheduler.schedule("background", task("bg2")),
    scheduler.schedule("background", task("bg3")),
    scheduler.schedule("maintenance", task("m1")),
    scheduler.schedule("interactive", task("i1")),
    scheduler.schedule("interactive", task("i2")),
  ]
  // Two background slots and one more for the first interactive; bg3 waits for the background cap.
  expect(started).toEqual(["bg1", "bg2", "m1"])
  await finish("m1")
  expect(started).toEqual(["bg1", "bg2", "m1", "i1"])
  await finish("bg1")
  expect(started).toEqual(["bg1", "bg2", "m1", "i1", "i2"])
  await finish("i1")
  expect(started).toEqual(["bg1", "bg2", "m1", "i1", "i2", "bg3"])
  for (const name of ["bg2", "i2", "bg3"]) await finish(name)
  expect(await Promise.all(jobs)).toEqual(["bg1", "bg2", "bg3", "m1", "i1", "i2"])
  expect(scheduler.stats()).toMatchObject({ queued: 0, started: 6, running: { interactive: 0, background: 0 } })
})

test("a background request that waited long enough ranks with interactive ones", async () => {
  let clock = 0
  const scheduler = createScheduler({ limit: 1, ageMs: 4_000, now: () => clock, onWait() {} })
  const { started, task, finish } = tracked()
  void scheduler.schedule("interactive", task("i1"))
  void scheduler.schedule("background", task("old"))
  clock = 5_000
  void scheduler.schedule("interactive", task("i2"))
  await finish("i1")
  expect(started).toEqual(["i1", "old"])
  await finish("old")
  expect(started).toEqual(["i1", "old", "i2"])
  await finish("i2")
})

test("an aborted request leaves the queue without running, and failures free their slot", async () => {
  const scheduler = createScheduler({ limit: 1, onWait() {} })
  const { started, task, finish } = tracked()
  const first = scheduler.schedule("interactive", () => Promise.reject(new Error("boom")))
  const controller = new AbortController()
  const dropped = scheduler.schedule("interactive", task("dropped"), { signal: controller.signal })
  const next = scheduler.schedule("interactive", task("next"))
  controller.abort()
  await expect(dropped).rejects.toThrow()
  await expect(first).rejects.toThrow("boom")
  await tick()
  expect(started).toEqual(["next"])
  await finish("next")
  expect(await next).toBe("next")
})

test("warns with what's running when a request waited too long", async () => {
  let clock = 0
  const messages: string[] = []
  const scheduler = createScheduler({ limit: 1, warnMs: 2_000, now: () => clock, onWait: (m) => messages.push(m) })
  const { task, finish } = tracked()
  void scheduler.schedule("background", task("slow"), { label: "githubViewedFiles" })
  void scheduler.schedule("interactive", task("late"), { label: "gitFileDiff" })
  clock = 2_500
  await finish("slow")
  expect(messages).toEqual(["gitFileDiff (interactive) waited 2500ms behind nothing; 0 more queued"])
  await finish("late")
})

test("wrap schedules method calls and passes events through", async () => {
  const scheduler = createScheduler({ limit: 1, onWait() {} })
  const calls: number[] = []
  const target = {
    events: { on: () => "subscribed" },
    read(input: number) {
      calls.push(input)
      return Promise.resolve(input * 2)
    },
  }
  const wrapped = scheduler.wrap(target, "background")
  expect(wrapped.events.on()).toBe("subscribed")
  expect(await Promise.all([wrapped.read(1), wrapped.read(2)])).toEqual([2, 4])
  expect(calls).toEqual([1, 2])
})

test("dispose rejects queued requests and later ones", async () => {
  const scheduler = createScheduler({ limit: 1, onWait() {} })
  const { task, finish } = tracked()
  const running = scheduler.schedule("interactive", task("running"))
  const queued = scheduler.schedule("interactive", task("queued"))
  scheduler.dispose()
  await expect(queued).rejects.toThrow()
  await expect(scheduler.schedule("interactive", task("late"))).rejects.toThrow()
  await finish("running")
  expect(await running).toBe("running")
})

test("a task that throws before returning a promise rejects and frees its slot", async () => {
  const scheduler = createScheduler({ limit: 1, onWait() {} })
  const thrown = scheduler.schedule("interactive", () => {
    throw new Error("sync failure")
  })
  await expect(thrown).rejects.toThrow("sync failure")
  expect(await scheduler.schedule("interactive", async () => "after")).toBe("after")
  await tick()
  expect(scheduler.stats().running.interactive).toBe(0)
})
