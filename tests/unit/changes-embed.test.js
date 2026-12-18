import { afterEach, expect, test } from "bun:test"
import { createChangesEmbed } from "../../gui/changes-embed"

const original = globalThis.task
afterEach(() => {
  if (original) globalThis.task = original
  else delete globalThis.task
})

function signal() {
  const listeners = []
  return { Connect: (fn) => listeners.push(fn), Fire: (...args) => listeners.forEach((fn) => fn(...args)) }
}
function fixture() {
  const jobs = new Set()
  globalThis.task = {
    delay: (_, fn) => {
      jobs.add(fn)
      return { cancel: () => jobs.delete(fn) }
    },
  }
  const state = { url: "about:blank", status: "ready", loading: false }
  const routed = { id: "first", directory: "/repo", serverId: "local" }
  const binding = { sessionId: "first", directory: "/repo", tab: "changes" }
  const frames = []
  const closed = []
  const errors = []
  const received = []
  const bindings = []
  let count = 0
  let visible = true
  const Embeds = {
    Changed: signal(),
    Message: signal(),
    Available: () => true,
    CreateAsync: async () => String(++count),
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
      Layout: { PanelState: () => (visible ? "visible" : "closed") },
    },
  }
  const page = createChangesEmbed(ctx, () => "true", {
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
    hide: () => {
      visible = false
    },
  }
}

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
  for (const job of [...jobs]) job()
  expect(errors).toHaveLength(0)
  expect(frames).toHaveLength(2)
  expect(jobs.size).toBe(0)
})
