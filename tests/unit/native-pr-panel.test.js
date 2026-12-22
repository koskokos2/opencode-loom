import { beforeEach, expect, mock, test } from "bun:test"

mock.module("@opencode/ui", () => {
  const node =
    (type) =>
    (...args) => ({ type, args })
  return Object.fromEntries(
    "row col box text rich button iconButton icon field loader frame virtualList image tooltip checkbox markdown"
      .split(" ")
      .map((name) => [name, node(name)]),
  )
})
const { writeDialog } = require("../../gui/pr-write-dialog")
const { compose, resolve, commentActions } = require("../../gui/pr-comments")
const { reviewFiles } = require("../../gui/pr-files")
const { barFit } = require("../../gui/pr-threads")
const { toolButton } = require("../../gui/pr-parts")
const { rerunWatch } = require("../../gui/pr-reruns")
const { installReader } = require("../../gui/pr-reader")

const signal = () => {
  const listeners = []
  let version = 0
  return {
    Connect: (fn) => listeners.push(fn),
    Version: () => version,
    Fire: (...args) => {
      version++
      listeners.forEach((fn) => fn(...args))
    },
  }
}
const said = (id, body = "Text") => ({
  id,
  url: "https://github.com/example/demo/pull/17#" + id,
  author: "viewer",
  body,
  created: 1,
  canEdit: true,
})
const thread = { id: "thread", replyTo: 3, path: "a.ts", line: 2, comments: [said("first")] }
const pr = {
  repo: "example/demo",
  number: 17,
  id: "pr",
  title: "Change",
  url: "https://github.com/example/demo/pull/17",
  description: "",
  viewer: "viewer",
  author: "author",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  base: "main",
  branch: "topic",
  state: "OPEN",
  threads: [thread],
  conversation: [],
  checkItems: [],
  reviewers: [],
  additions: 1,
  deletions: 1,
}
const settle = () => new Promise((done) => setTimeout(done))
beforeEach(() => {
  globalThis.task = { delay: () => ({ cancel() {} }), defer: (fn) => fn() }
})
function host() {
  const toasts = []
  const calls = []
  const env = { latest: pr, toasts, calls, now: 100000 }
  const stored = new Map()
  const ctx = {
    id: "loom",
    CreateSignal: signal,
    CreateEditor() {
      let text = ""
      return { Text: () => text, SetText: (v) => (text = v), Focus() {}, KeyPressed: signal(), Changed: signal() }
    },
    AddDialog() {},
    AddPopover() {},
    Disposing: signal(),
    services: {
      Dialog: { IsOpen: () => false, AnyOpen: () => false, Close() {}, Open() {} },
      Sessions: { Routed: () => ({ id: "one", serverId: "local", directory: "" }), RoutedChanged: signal() },
      Server: { Connected: signal() },
      Layout: { PanelState: () => "visible", StoredPanels: () => [] },
      System: { Now: () => env.now },
      Toast: { Show: ({ title }) => toasts.push(title), Error: (title) => toasts.push("Error: " + title) },
      Store: {
        Value(key, initial) {
          if (!stored.has(key)) {
            let value = initial
            const changed = signal()
            stored.set(key, {
              Get: () => value,
              Set: (next) => (value = next),
              Version: () => 0,
              Changed: changed,
            })
          }
          return stored.get(key)
        },
      },
    },
  }
  env.rpc = async (method, input) => {
    if (method === "githubPullRequest") return env.read ? env.read() : { status: "ok", pr: env.latest }
    if (method === "githubFolderRepos") return { repos: {} }
    calls.push([method, input])
    return { ok: true }
  }
  return { ctx, env }
}
function dialog() {
  const { ctx, env } = host()
  const write = writeDialog(
    ctx,
    env.rpc,
    () => {},
    () => {},
    () => true,
  )
  const find = (value, key) => {
    if (!value || typeof value !== "object") return
    if (value.key === key) return value
    for (const item of Object.values(value)) {
      const found = find(item, key)
      if (found) return found
    }
  }
  const show = (shown) => {
    const rows = [{ id: "thread:footer", reply: "reply:thread", render: () => [] }]
    write.inline(shown, rows)
    const nodes = rows.flatMap((row) => row.render())
    return (key) => find(nodes, key)
  }
  return { env, write, show }
}
test("a reply posts after the base moves, a push or a merge", async () => {
  const { env, write, show } = dialog()
  for (const change of [{ baseSha: "new" }, { headSha: "new" }, { state: "MERGED" }]) {
    env.latest = { ...pr, ...change, threads: [{ ...thread, outdated: true }] }
    write.open(pr, compose(env.rpc, pr, thread))
    await settle()
    show(pr)("loom-write-body").editor.SetText("Done")
    show(pr)("loom-write-confirm").onPress()
    await settle()
    expect(env.calls.pop()?.[0]).toBe("githubReplyThread")
  }
})
test("Reply & resolve works once the reply that blocked it is on screen", async () => {
  const { env, write, show } = dialog()
  write.open(pr, compose(env.rpc, pr, thread))
  await settle()
  show(pr)("loom-write-body").editor.SetText("Done")
  env.latest = { ...pr, threads: [{ ...thread, comments: [...thread.comments, said("incoming")] }] }
  show(pr)("loom-write-alternative").onPress()
  await settle()
  expect(show(pr)("loom-write-error")).toBeDefined()
  expect(env.calls).toEqual([])
  show(env.latest)("loom-write-alternative").onPress()
  await settle()
  expect(env.calls.map(([method]) => method)).toEqual(["githubReplyThread", "githubResolveThread"])
})
test("resolving another thread leaves the open reply alone", async () => {
  const { env, write, show } = dialog()
  write.open(pr, compose(env.rpc, pr, thread))
  await settle()
  show(pr)("loom-write-body").editor.SetText("Half a thought")
  write.open(pr, resolve(env.rpc, thread))
  await settle()
  expect(env.calls.map(([method]) => method)).toEqual(["githubResolveThread"])
  expect(write.editing()).toBe("reply:thread")
  expect(show(pr)("loom-write-body").editor.Text()).toBe("Half a thought")
})
test("ticking two checklist items in a row sends the second against the first one's result", async () => {
  const { env, write } = dialog()
  const comment = said("list", "- [ ] One\n- [ ] Two")
  const tick = commentActions(env.rpc, write.open, () => [], write.editing).task(pr, comment, true)
  tick(0)()
  await settle()
  expect(comment.body).toBe("- [x] One\n- [ ] Two")
  tick(1)()
  await settle()
  expect(env.calls.map(([, input]) => input.expected)).toEqual(["- [ ] One\n- [ ] Two", "- [x] One\n- [ ] Two"])
})
function reader() {
  const { ctx, env } = host()
  const data = {
    rpc: env.rpc,
    openIn: { changed: signal(), describe() {} },
    git: new Map(),
    generation() {},
    invalidate() {},
    refreshBranches() {},
    changes: {},
  }
  const merges = { observe() {}, find() {} }
  const panels = { exit() {}, register() {} }
  const panel = installReader(
    ctx,
    data,
    panels,
    () => {},
    {},
    merges,
    () => {},
  )
  return { env, panel, text: () => JSON.stringify(panel.render(pr, "pr/example/demo/17", undefined, 600)) }
}
test("the panel stays up while it reloads after a write, and an older read can't replace the result", async () => {
  const { env, panel, text } = reader()
  await panel.load(pr)
  expect(text()).not.toContain("Loading pull request")
  const reads = [Promise.withResolvers(), Promise.withResolvers()]
  const waiting = [...reads]
  env.read = () => waiting.shift().promise
  void panel.load(pr, true)
  panel.afterWrite(pr)
  expect(text()).not.toContain("Loading pull request")
  reads[1].resolve({ status: "ok", pr: { ...pr, title: "Written" } })
  await settle()
  reads[0].resolve({ status: "ok", pr: { ...pr, title: "Earlier" } })
  await settle()
  expect(text()).toContain("Written")
})
test("a load error stays up while the panel tries again", async () => {
  const { env, panel, text } = reader()
  env.read = () => Promise.reject(Error("offline"))
  await panel.load(pr)
  expect(text()).toContain("Could not reach GitHub")
  const read = Promise.withResolvers()
  env.read = () => read.promise
  void panel.load(pr, true)
  expect(text()).toContain("Could not reach GitHub")
  read.resolve({ status: "ok", pr })
  await settle()
  expect(text()).not.toContain("Could not reach GitHub")
})
test("the panel catches up when the diff tab has read newer commits, without reloading for the same ones", async () => {
  const { env, panel, text } = reader()
  await panel.load(pr)
  let reads = 0
  const newer = { ...pr, headSha: "c".repeat(40), title: "Newer" }
  env.read = async () => (reads++, { status: "ok", pr: newer })
  env.now += 10000
  panel.seen(pr)
  expect(reads).toBe(0)
  panel.seen(newer)
  await settle()
  expect(text()).toContain("Newer")
  panel.seen(newer)
  expect(reads).toBe(1)
})

test("thread actions become icons before any filter loses its label", () => {
  const tools = { bulk: 2, seen: 1, rail: 0 }
  expect(barFit(0, tools)).toEqual({ compact: false, labels: 3 })
  expect(barFit(900, tools)).toEqual({ compact: false, labels: 3 })
  expect(barFit(520, tools)).toEqual({ compact: true, labels: 3 })
  expect(barFit(470, tools)).toEqual({ compact: true, labels: 2 })
  expect(barFit(240, tools).compact).toBe(true)
})

test("an icon-only action keeps its name for the tooltip and screen readers", () => {
  const action = { key: "fix", icon: "fix", text: "Fix 3", help: "Fix the shown threads", size: "small" }
  expect(toolButton(false, action)).toEqual({ type: "button", args: [action] })
  expect(toolButton(true, action)).toEqual({
    type: "iconButton",
    args: [{ key: "fix", icon: "fix", size: "small", label: "Fix 3", help: "Fix 3: Fix the shown threads" }],
  })
})

test("the panel keeps the PR on screen when GitHub can't be read", async () => {
  const { env, panel, text } = reader()
  await panel.load(pr)
  env.read = async () => ({ status: "logged-out" })
  await panel.load(pr, true)
  expect(text()).toContain("isn't signed in")
  expect(text()).toContain("topic → main")
})
test("re-run jobs show as pending until GitHub lists the new ones", async () => {
  const waits = []
  globalThis.task.delay = (seconds, run) => (waits.push([seconds, run]), { cancel() {} })
  const job = { name: "unit", runId: 5, jobId: 1, status: "fail" }
  let shown = { ...pr, checkItems: [job] }
  const later = [shown, { ...pr, checkItems: [{ ...job, jobId: 2, status: "pass" }] }]
  const watch = rerunWatch(
    () => shown,
    async () => void (shown = later.shift()),
    () => {},
  )
  const status = () => watch.apply(shown).checkItems.map((c) => c.status)
  watch.started(pr, [{ name: "unit", runId: 5, jobId: 1 }])
  expect(status()).toEqual(["pending"])
  await waits.shift()[1]()
  expect(status()).toEqual(["pending"])
  expect(waits[0][0]).toBe(3)
  await waits.shift()[1]()
  expect(status()).toEqual(["pass"])
  expect(waits).toEqual([])
  expect(watch.apply(shown)).toBe(shown)
})

test("the files button stays on a narrow panel and jumps from a popover", () => {
  const shown = { value: { shown: true }, version: 0 }
  const opened = []
  let popover
  const ctx = {
    CreateSignal: signal,
    AddPopover: (spec) => (popover = spec),
    Disposing: signal(),
    services: {
      Store: {
        Value: () => ({ Get: () => shown.value, Set: (v) => (shown.value = v), Version: () => ++shown.version }),
      },
      Popover: { Toggle: (spec) => opened.push(spec), Close: () => opened.pop() },
    },
  }
  const files = reviewFiles(ctx)
  const rows = [{ path: "src/a.ts" }, {}, { path: "lib/a.ts" }, { path: "b.ts" }, { path: "b.ts" }]
  const jumps = []
  const button = (list, wide) => files.toggle(list, wide, "src/a.ts", (path) => jumps.push(path))[0].args[0]
  button(rows, false).onPress()
  expect(opened[0].anchorKey).toBe("loom-thread-files")
  const list = popover.render().args[1][0].args[1].slice(1)
  expect(list.map((row) => row.args[0].label)).toEqual(["src/a.ts, 1 thread", "lib/a.ts, 1 thread", "b.ts, 2 threads"])
  expect(list.map((row) => row.args[1].filter((n) => n.type === "text")[1].args[0])).toEqual([
    "src/a.ts",
    "lib/a.ts",
    "b.ts",
  ])
  list[2].args[0].onPress()
  expect(jumps).toEqual(["b.ts"])
  expect(opened).toHaveLength(0)
  expect(button([], false).disabled).toBe(true)
  expect(button(rows.slice(0, 1), true).label).toBe("Files with comments")
  button(rows, true).onPress()
  expect(shown.value).toEqual({ shown: false })
  expect(opened).toHaveLength(0)
})
