import { afterEach, expect, test } from "bun:test"
import { loadGui, tasks } from "../support/native-host"

let timers
afterEach(() => timers?.restore())

function signal() {
  const listeners = []
  const Fire = (...args) => listeners.forEach((fn) => fn(...args))
  return { Connect: (fn) => listeners.push(fn), Fire, Version: () => 0 }
}
function fixture() {
  timers = tasks()
  const jobs = timers.waiting
  const state = { url: "about:blank", status: "ready", loading: false }
  const routed = { id: "first", directory: "/repo", serverId: "local" }
  const binding = { sessionId: "first", directory: "/repo", tab: "changes" }
  const frames = []
  const created = []
  const closed = []
  const errors = []
  const received = []
  const bindings = []
  let count = 0
  let panel = "visible"
  const Embeds = {
    Changed: signal(),
    Message: signal(),
    Available: () => true,
    CreateAsync: async (options) => {
      created.push(options)
      return String(++count)
    },
    State: () => state,
    EvalAsync: async () => true,
    Close: (id) => closed.push(id),
    PostMessage: (_id, frame) => {
      frames.push(frame)
      return true
    },
  }
  const ctx = {
    CreateSignal: signal,
    Disposing: signal(),
    services: {
      Embeds,
      System: { Now: () => 0 },
      Sessions: { Routed: () => routed, RoutedChanged: signal() },
      Layout: { PanelState: () => panel },
    },
  }
  const look = { dark: true }
  const { createChangesEmbed } = loadGui("changes-embed.js")
  const page = createChangesEmbed(ctx, () => "true", {
    theme: () => ({ ...look }),
    ready: (owner) => bindings.push(owner),
    failed: (e) => errors.push(e),
    receive: (_, body) => received.push(body),
  })
  async function ready() {
    await Promise.resolve()
    await Promise.resolve()
    const hello = frames.at(-1)
    expect(hello.kind).toBe("bind")
    Embeds.Message.Fire(String(count), { kind: "ready", v: 1, scope: hello.scope })
    return bindings.at(-1)
  }
  return {
    state,
    routed,
    binding,
    frames,
    look,
    created,
    jobs,
    closed,
    errors,
    received,
    bindings,
    page,
    ready,
    ctx,
    Embeds,
    count: () => count,
    hide: (next = "closed") => {
      panel = next
    },
  }
}

test("a cold renderer can reply late without extending a warm rebind or sending unbounded retries", async () => {
  const { page, binding, ready, jobs, frames, errors, closed } = fixture()
  function advance(seconds) {
    let elapsed = 0
    while (elapsed < seconds && jobs.size) {
      const [next] = jobs
      elapsed += next.seconds
      void timers.start(next)
    }
    return elapsed
  }
  page.bind(binding)
  await Promise.resolve()
  await Promise.resolve()
  expect(advance(8)).toBeGreaterThanOrEqual(8)
  expect(errors).toEqual([])
  expect((await ready()).sessionId).toBe(binding.sessionId)
  page.unbind()
  const start = frames.length
  page.bind(binding)
  expect(advance(20)).toBeCloseTo(4.5)
  expect(frames.length - start).toBe(30)
  expect(closed).toEqual(["1"])
  expect(errors).toHaveLength(1)
})

test("one embed survives tab reuse and rejects a late result even after returning to the original binding", async () => {
  const { page, binding, ready, ctx, routed, frames, Embeds, received, count } = fixture()
  expect(count()).toBe(0)
  page.bind(binding)
  const first = await ready()
  const old = { ...frames[0], kind: "part", seq: 1, part: 0, text: "1", last: true }
  page.bind({ ...binding })
  expect(frames).toHaveLength(1)
  routed.id = "second"
  ctx.services.Sessions.RoutedChanged.Fire()
  page.bind({ ...binding, sessionId: "second" })
  await ready()
  routed.id = "first"
  ctx.services.Sessions.RoutedChanged.Fire()
  page.bind(binding)
  const latest = await ready()
  expect(page.send(first, "stale")).toBe(false)
  expect(count()).toBe(1)
  Embeds.Message.Fire("1", old)
  expect(received).toEqual([])
  const scope = frames.at(-1).scope
  Embeds.Message.Fire("2", { ...old, scope })
  Embeds.Message.Fire("1", { ...old, scope })
  expect(received).toEqual([1])
  expect(page.send(latest, "current")).toBe(true)
})
test("unexpected navigation destroys the surface, drops pending data and never replays an action on retry", async () => {
  const { page, binding, ready, Embeds, closed, errors, frames, state, jobs, ctx } = fixture()
  page.bind(binding)
  const owner = await ready()
  expect(page.send(owner, "first")).toBe(true)
  expect(page.send(owner, "queued")).toBe(true)
  state.url = "https://example.invalid/"
  Embeds.Changed.Fire("1")
  expect(closed).toEqual(["1"])
  expect(jobs.size).toBe(0)
  expect(errors).toHaveLength(1)
  state.url = "about:blank"
  page.bind(binding)
  await ready()
  expect(frames.map((m) => m.kind)).toEqual(["bind", "part", "bind"])
  ctx.Disposing.Fire()
  expect(closed).toEqual(["1", "2"])
})
test("closing the panel during a transfer cancels the retry without a renderer error", async () => {
  const { page, binding, ready, errors, jobs, hide, frames } = fixture()
  page.bind(binding)
  page.send(await ready(), "content")
  hide()
  timers.step()
  expect(errors).toHaveLength(0)
  expect(frames.map((m) => m.kind)).toEqual(["bind", "part", "unbind"])
  expect(jobs.size).toBe(0)
})

test("a listed tab keeps its scope, pauses retries and cannot trigger hidden actions", async () => {
  const { page, binding, ready, hide, Embeds, frames, jobs, errors, received } = fixture()
  page.bind(binding)
  const owner = await ready()
  page.send(owner, "pending")
  const { scope } = frames[0]
  hide("listed")
  for (let pass = 0; pass < 6; pass++) {
    for (const job of [...jobs]) await timers.start(job)
  }
  const packet = { v: 1, kind: "part", scope, seq: 1, part: 0, text: "1", last: true }
  Embeds.Message.Fire("1", packet)
  Embeds.Message.Fire("1", { v: 1, kind: "ack", scope, seq: 1, part: 0 })
  hide("visible")
  page.bind(binding)
  Embeds.Message.Fire("1", packet)
  Embeds.Message.Fire("1", { ...packet, seq: 2, text: "2" })
  expect(received).toEqual([2])
  expect(errors).toEqual([])
  expect(frames.filter((f) => f.kind === "visibility").map((f) => f.visible)).toEqual([false, true])
  expect(frames.filter((f) => f.kind === "part")).toHaveLength(1)
  expect(page.send(owner, "next")).toBe(true)
})

test("a reload missed by the host state snapshot closes the page, but a stale probe cannot close a new binding", async () => {
  const { page, binding, ready, Embeds, jobs, errors, closed } = fixture()
  page.bind(binding)
  await ready()
  const slow = Promise.withResolvers()
  Embeds.EvalAsync = () => slow.promise
  const [run] = jobs
  const probe = timers.start(run)
  page.unbind()
  page.bind(binding)
  await ready()
  slow.resolve(false)
  await probe
  expect(errors).toEqual([])
  Embeds.EvalAsync = async () => false
  await timers.start([...jobs][0])
  expect(closed).toEqual(["1"])
  expect(errors).toHaveLength(1)
})

test("switching sessions discards partial inbound and outbound patches", async () => {
  const { page, binding, ready, Embeds, jobs, errors, frames, routed, ctx, received } = fixture()
  page.bind(binding)
  const first = await ready()
  const part = { v: 1, scope: frames[0].scope, kind: "part", seq: 1, part: 0, last: false, text: '"start' }
  Embeds.Message.Fire("1", part)
  page.send(first, "a".repeat(300000))
  routed.id = "next"
  ctx.services.Sessions.RoutedChanged.Fire()
  expect(jobs.size).toBe(0)
  page.bind({ ...binding, sessionId: "next" })
  await ready()
  Embeds.Message.Fire("1", { ...part, part: 1, last: true, text: 'end"' })
  Embeds.Message.Fire("1", { ...part, kind: "offline" })
  expect(errors).toEqual([])
  expect(received).toEqual([])
  expect(page.send(first, "stale")).toBe(false)
})

test("the page starts on Desktop's background and each binding carries the current theme", async () => {
  const { page, binding, ready, frames, look, created } = fixture()
  page.bind(binding)
  await ready()
  expect(created).toMatchObject([{ url: "about:blank", backgroundColor: "bg-base" }])
  expect(frames.at(-1).theme).toEqual({ dark: true })
  page.unbind()
  look.dark = false
  page.bind(binding)
  expect(frames.at(-1)).toMatchObject({ kind: "bind", theme: { dark: false } })
})

test("one loading message covers the full-size page until its view is drawn, even from behind another tab", async () => {
  const { page, binding, ready, hide, Embeds, frames, received } = fixture()
  page.bind(binding)
  const keys = (tab = binding) =>
    page.render(tab).args[1].map(({ args: [props] }) => [props.key, props.opacity, props.h])
  const message = ["loom-changes-start", undefined, undefined]
  const embed = (opacity) => ["loom-changes-embed", opacity, "full"]
  await ready()
  expect(keys()).toEqual([embed(0), message])
  hide("listed")
  const text = JSON.stringify({ kind: "drawn" })
  Embeds.Message.Fire("1", { v: 1, kind: "part", scope: frames[0].scope, seq: 1, part: 0, last: true, text })
  expect(received).toEqual([])
  hide("visible")
  expect(keys()).toEqual([embed(1)])

  // Another tab's page is never shown in place of the one that's loading.
  const other = { ...binding, tab: "changes/example/demo/17" }
  expect(keys(other)).toEqual([message])
  page.bind(other)
  expect(keys(other)).toEqual([embed(0), message])
  expect(JSON.stringify(page.render(other))).toContain("Loading #17 changes")
})

test("reads and accepted commits still arrive just after another tab covers the page; actions don't", async () => {
  const { page, binding, ready, hide, Embeds, frames, received } = fixture()
  page.bind(binding)
  await ready()
  const { scope } = frames[0]
  hide("listed")
  const kinds = ["read", "prShown", "copy", "switch", "cancel", "settings"]
  kinds.forEach((kind, i) =>
    Embeds.Message.Fire("1", {
      v: 1,
      kind: "part",
      scope,
      seq: i + 1,
      part: 0,
      last: true,
      text: JSON.stringify({ kind }),
    }),
  )
  expect(received.map(({ kind }) => kind)).toEqual(["read", "prShown", "cancel", "settings"])
})
