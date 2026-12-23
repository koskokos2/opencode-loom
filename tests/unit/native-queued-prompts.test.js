import { afterEach, beforeEach, expect, test } from "bun:test"
import { observeActivity } from "../../src/agent-activity"
import { recheckPrompts } from "../../gui/queued-prompts"
import { asRequest, signal, tasks } from "../support/native-host"

let timers
beforeEach(() => {
  timers = tasks()
})
afterEach(() => timers.restore())

const settle = () => new Promise((resolve) => setImmediate(resolve))
const listed = (...ids) => ({ ok: true, status: 200, json: { data: ids.map((id) => ({ id })) } })

function setup(reply) {
  const log = observeActivity()
  const paths = []
  const Disposing = signal()
  let redraws = 0
  const recheck = recheckPrompts(
    {
      Disposing,
      services: {
        Server: {
          EncodeUri: encodeURIComponent,
          RequestAsync: asRequest(async (_method, path) => {
            paths.push(path)
            return reply(path)
          }),
        },
      },
    },
    () => log,
    () => redraws++,
  )
  return {
    log,
    prompts: () => log.prompts().map(({ session, inboxID }) => [session, inboxID]),
    paths,
    Disposing,
    redraws: () => redraws,
    queue: (sessionID, inboxID) => {
      log.receive("session.inbox.enqueued", { sessionID, inboxID, item: { type: "user" } }, sessionID, "/work", 1)
      recheck()
    },
    check: async () => {
      timers.step()
      await settle()
    },
  }
}

test("a prompt the server no longer holds stops counting, and one still waiting is checked again", async () => {
  let held = ["b"]
  const { log, prompts, paths, queue, check, redraws } = setup((path) =>
    path.includes("gone") ? { ok: false, status: 404 } : listed(...held),
  )
  queue("s", "a")
  queue("s", "b")
  queue("gone", "c")
  await check()
  expect(paths).toEqual(["/api/session/s/inbox", "/api/session/gone/inbox"])
  expect(prompts()).toEqual([["s", "b"]])
  expect(redraws()).toBe(1)
  held = []
  await check()
  expect(log.queued().size).toBe(0)
  expect(timers.waiting.size).toBe(0)
})

test("a failed check and a prompt queued during one change nothing", async () => {
  let answer
  const { prompts, queue, check, Disposing } = setup(() => new Promise((resolve) => (answer = resolve)))
  queue("s", "a")
  await check()
  answer({ ok: false, status: 0 })
  await settle()
  expect(prompts()).toEqual([["s", "a"]])
  await check()
  queue("s", "late")
  answer(listed())
  await settle()
  expect(prompts()).toEqual([["s", "late"]])
  Disposing.Fire()
  expect(timers.waiting.size).toBe(0)
})
