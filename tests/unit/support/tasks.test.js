import { afterEach, beforeEach, expect, test } from "bun:test"
import { asDesktop, tasks } from "../../support/tasks"

let timers
beforeEach(() => (timers = tasks()))
afterEach(() => timers.restore())

test("a task cancelled after its callback returned never gets the replies or waits it left unfinished", async () => {
  for (const cancel of [false, true]) {
    const reply = Promise.withResolvers()
    const request = asDesktop(() => reply.promise)
    const done = []
    const read = async () => {
      await request()
      done.push("reply")
    }
    const rest = async () => {
      await task.wait(1)
      done.push("wait")
    }
    const timer = task.delay(1, () => {
      void read()
      void rest()
    })
    timers.step()
    if (cancel) timer.cancel()
    reply.resolve()
    await timers.settle()
    expect(new Set(done)).toEqual(new Set(cancel ? [] : ["reply", "wait"]))
  }
})

test("a task that cancels itself loses its later awaits and the timers it starts, but others carry on", async () => {
  const request = asDesktop(async () => "reply")
  const done = []
  const timer = task.delay(1, async () => {
    timer.cancel()
    task.delay(1, () => done.push("timer"))
    await request()
    done.push("reply")
  })
  task.delay(1, async () => done.push(await request()))
  await timers.settle()
  expect(done).toEqual(["reply"])
})
