import { expect, test } from "bun:test"
import { agentPrs } from "../../gui/agent-prs"

const now = 1800000000000
const offer = { repo: "example/demo", number: 17, at: now, auto: true }
function fixture(saved, rows = [offer]) {
  const opens = []
  const event = {
    Connect(fn) {
      this.fire = fn
    },
  }
  const signal = { Connect() {}, Fire() {}, Version() {} }
  let pill, start
  let tabs = [{ sessionId: "one", server: "local" }]
  const ctx = {
    CreateSignal: () => signal,
    Disposing: signal,
    AddSetting() {},
    AddComposerPill: (options) => {
      pill = options
    },
    services: {
      System: { Now: () => now },
      Tabs: { List: () => tabs, Changed: signal },
      Server: { IsLive: () => true, Connected: signal, OnEvent: (name) => (name.endsWith(".openPr") ? event : signal) },
      Servers: { Current: () => "local" },
      Layout: { OpenPanel: (_, args) => opens.push(args) },
      Store: {
        Value(name, fallback) {
          let version = 0
          return {
            Changed: signal,
            Version: () => version,
            Get: () => saved[name] ?? fallback,
            Set(value) {
              saved[name] = value
              version++
            },
          }
        },
      },
    },
  }
  const previous = globalThis.task
  try {
    globalThis.task = {
      defer: (fn) => {
        start = fn
      },
    }
    agentPrs(ctx, async () => ({ prs: { one: await rows } }))
  } finally {
    globalThis.task = previous
  }
  start()
  return {
    opens,
    event,
    show: () => pill.show({ sessionId: "one" }),
    close: () => {
      tabs = []
    },
  }
}
const settle = () => new Promise((resolve) => queueMicrotask(resolve))
test("agent suggestions survive until opened or dismissed and stay handled across restarts", async () => {
  const saved = { agentPrs: { mode: "suggest" } }
  const app = fixture(saved)
  await settle()
  app.event.fire({ data: { ...offer, sessionID: "one" } })
  expect(app.show().label).toBe("PR #17")
  app.show().rows[0].run()
  expect(app.opens).toEqual([{ instance: "pr/example/demo/17", sessionId: "one", background: true, mode: "select" }])
  const next = { ...offer, number: 18, at: now - 1 }
  app.event.fire({ data: { ...next, sessionID: "one" } })
  app.show().rows.at(-1).run()
  const restart = fixture(saved, [offer, next])
  await settle()
  expect(restart.show()).toBeUndefined()
  expect(restart.opens).toEqual([])
})
test("automatic offers respect Off, explicit requests, expiry and closed sessions", async () => {
  const off = fixture({ agentPrs: { mode: "off" } })
  const normal = fixture({}, [offer, { ...offer, number: 18, at: 0 }])
  const late = fixture({})
  late.close()
  await settle()
  expect(off.opens).toEqual([])
  off.event.fire({ data: { ...offer, sessionID: "one", auto: false, at: now + 1 } })
  expect(off.opens).toHaveLength(1)
  expect(normal.opens).toHaveLength(1)
  expect(late.opens).toEqual([])
})
