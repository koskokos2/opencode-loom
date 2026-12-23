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
const { compose, resolve, edit, commentActions } = require("../../gui/pr-comments")
const { reviewFiles } = require("../../gui/pr-files")
const { barFit } = require("../../gui/pr-threads")
const { busyButtons } = require("../../gui/busy-buttons")
const { toolButton } = require("../../gui/pr-parts")
const { markDiff } = require("../../gui/pr-revision")
const { rerunWatch } = require("../../gui/pr-reruns")
const { installReader } = require("../../gui/pr-reader")
const { conversations } = require("../../gui/pr-conversations")
const { tabDetails } = require("../../gui/pr-tabs")
const { checkRows } = require("../../gui/pr-checks")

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
  const env = {
    latest: pr,
    toasts,
    calls,
    now: 100000,
    server: "local",
    restarted: signal(),
    actions: [],
    opened: [],
    described: [],
  }
  const stored = new Map()
  const ctx = {
    id: "loom",
    CreateSignal: signal,
    CreateEditor() {
      let text = ""
      const editor = {
        Text: () => text,
        SetText: (v) => (text = v),
        Focus() {},
        KeyPressed: signal(),
        Changed: signal(),
      }
      ctx.editor ??= editor
      return editor
    },
    AddDialog() {},
    AddPopover() {},
    Disposing: signal(),
    FocusChanged: signal(),
    services: {
      Dialog: { IsOpen: () => false, AnyOpen: () => false, Close() {}, Open: () => env.opening?.() },
      Sessions: { Routed: () => ({ id: "one", serverId: "local", directory: "" }), RoutedChanged: signal() },
      Server: { Connected: signal(), OnEvent: (name) => (name === "server.connected" ? env.restarted : signal()) },
      Servers: { Current: () => env.server },
      Layout: {
        PanelState: () => "visible",
        StoredPanels: () => ["loom:pr/example/demo/17"],
        OpenPanel: (_, { instance }) => env.opened.push(instance),
      },
      System: { Now: () => env.now },
      Toast: {
        Show: ({ title, description, actions = [] }) => {
          toasts.push(title)
          env.described.push(description)
          env.actions.push(...actions)
        },
        Error: (title) => toasts.push("Error: " + title),
      },
      Store: {
        Value(key, initial) {
          if (!stored.has(key)) {
            let value = initial
            let version = 0
            const changed = signal()
            stored.set(key, {
              Get: () => value,
              Set: (next) => (version++, (value = next)),
              Version: () => version,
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
    if (method === "githubPullRequestSummary") {
      env.summaries = (env.summaries ?? 0) + 1
      return env.summary ? { pr: env.summary } : {}
    }
    if (method === "githubFolderRepos") return { repos: env.repos ?? {} }
    calls.push([method, input])
    return { ok: true }
  }
  return { ctx, env }
}
function find(value, key) {
  if (!value || typeof value !== "object") return
  if (value.key === key) return value
  for (const item of Object.values(value)) {
    const found = find(item, key)
    if (found) return found
  }
}
function dialog() {
  const { ctx, env } = host()
  const write = writeDialog(
    ctx,
    env.rpc,
    () => {},
    () => {},
    () => !env.hidden,
    () => env.shown ?? structuredClone(pr),
  )
  const show = (shown) => {
    const rows = [{ id: "thread:footer", reply: "reply:thread", render: () => [] }]
    write.inline(shown, rows)
    const nodes = rows.flatMap((row) => row.render())
    return (key) => find(nodes, key)
  }
  const leave = () => {
    env.hidden = true
    ctx.services.Sessions.Routed = () => ({ id: "two", serverId: "local", directory: "" })
    ctx.services.Sessions.RoutedChanged.Fire()
  }
  return { ctx, env, write, show, leave }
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
  env.latest = {
    ...pr,
    threads: [{ ...thread, comments: [...thread.comments, { ...said("incoming"), author: "author" }] }],
  }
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
test("a reply is still sent, and a failure reported, after leaving for another session", async () => {
  for (const result of [{ ok: true }, { ok: false, output: "Rate limited" }]) {
    const { env, write, show, leave } = dialog()
    const read = Promise.withResolvers()
    env.read = () => read.promise
    const rpc = async (method, input) => {
      const reply = await env.rpc(method, input)
      return method === "githubReplyThread" ? result : reply
    }
    write.open(pr, compose(rpc, pr, thread))
    await settle()
    show(pr)("loom-write-body").editor.SetText("Done")
    show(pr)("loom-write-confirm").onPress()
    leave()
    read.resolve({ status: "ok", pr })
    await settle()
    expect(env.calls.map(([method]) => method)).toEqual(["githubReplyThread"])
    expect(env.toasts).toEqual([result.ok ? "Updated on GitHub" : "Error: example/demo#17: Rate limited"])
  }
})
test("resolving several threads in a row sends each once and shows it at once", async () => {
  const { env, write, leave } = dialog()
  const read = Promise.withResolvers()
  env.read = () => read.promise
  const other = { ...thread, id: "other", resolved: false }
  const latest = { ...pr, threads: [{ ...thread, resolved: false }, other] }
  env.shown = structuredClone(latest)
  const first = latest.threads[0]
  write.open(pr, resolve(env.rpc, first))
  write.open(pr, resolve(env.rpc, other))
  write.open(pr, resolve(env.rpc, first))
  expect(env.toasts).toEqual(["Still saving your last change"])
  expect(write.sending(pr, "thread:other")).toBe("Resolve thread")
  leave()
  read.resolve({ status: "ok", pr: latest })
  await settle()
  expect(env.calls.map(([, input]) => [input.threadId, input.resolved])).toEqual([
    ["thread", true],
    ["other", true],
  ])
  expect(env.shown.threads.map((t) => t.resolved)).toEqual([true, true])
  expect(write.sending(pr, "thread:other")).toBeUndefined()
})
test("ticking a box in a comment you had read doesn't make it unread, but someone else's edit does", async () => {
  const { ctx, env } = host()
  const comments = conversations(ctx, () => {})
  const body = "- [ ] One\n- [ ] Two"
  const list = { ...said("list", body), author: "author" }
  const shown = { ...pr, conversation: [list] }
  comments.mark(shown, list, true)
  const open = (_, intent) => intent.write().then(() => intent.applied(shown))
  commentActions(
    env.rpc,
    open,
    () => [],
    () => "",
    { ticked: comments.ticked },
  ).task(
    shown,
    list,
    true,
  )(1)()
  await settle()
  expect(list.body).toBe("- [ ] One\n- [x] Two")
  env.now += 5000
  const reloaded = { ...shown, conversation: [{ ...list, edited: env.now - 1000 }] }
  comments.observed(reloaded)
  expect(comments.unread(reloaded).size).toBe(0)
  env.now += 5000
  const theirs = { ...shown, conversation: [{ ...list, body: "- [ ] Three", edited: env.now + 1 }] }
  comments.observed(theirs)
  expect(comments.unread(theirs).size).toBe(1)
})
test("the panel says when GitHub has more checks and threads than it loaded, and never calls that passing", () => {
  const comments = { unread: () => new Set(), fresh: () => new Set() }
  const checkItems = [{ name: "build", status: "pass", jobId: 1, runId: 1 }]
  const text = (value) => JSON.stringify(value)
  const { ctx } = host()
  const partial = { ...pr, checks: "FAILURE", checkItems, missing: { checks: 20, threads: 5 } }
  const details = tabDetails(partial, comments)
  expect(details.map((tab) => tab.count)).toEqual(["1+", "", "1/21", ""])
  expect(details[2].dot).toBeDefined()
  expect(tabDetails({ ...partial, checks: "PENDING" }, comments)[2]).toMatchObject({ pending: true, dot: undefined })
  expect(tabDetails({ ...pr, checks: "SUCCESS", checkItems }, comments)[2]).toMatchObject({
    count: "1/1",
    pending: false,
    dot: undefined,
  })
  const rows = checkRows(
    ctx,
    partial,
    { passed: false },
    () => {},
    () => [],
    { checks: () => [] },
  )
  expect(text(rows[0].render())).toContain("Only 1 of 21 checks are loaded")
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
  const render = () => panel.render(pr, "pr/example/demo/17", undefined, 600)
  return { ctx, env, data, panel, render, text: () => JSON.stringify(render()) }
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
test("the header shows while reviews and checks load, and never replaces them", async () => {
  const { env, panel, text } = reader()
  const details = Promise.withResolvers()
  env.read = () => details.promise
  env.summary = { ...pr, title: "Early title", description: "" }
  const loading = panel.load(pr)
  expect(text()).toContain("Loading pull request")
  await settle()
  expect(text()).toContain("Early")
  expect(text()).toContain("Loading reviews and checks")
  expect(text()).not.toContain("Loading pull request")
  expect(text().match(/"type":"loader"/g)).toHaveLength(1)
  expect(text()).not.toContain("loom-detail-threads")
  expect(panel.known(pr)).toEqual({ pr: env.summary, at: env.now })
  details.resolve({ status: "ok", pr: { ...pr, title: "Full title" } })
  await loading
  expect(text()).toContain("Full")
  expect(text()).not.toContain("Loading reviews and checks")
  expect(env.summaries).toBe(1)
  await panel.load(pr, true)
  expect(env.summaries).toBe(1)
})
test("a failed read isn't hidden behind the header", async () => {
  const { env, panel, text } = reader()
  env.summary = { ...pr, title: "Early title" }
  env.read = () => Promise.reject(Error("offline"))
  await panel.load(pr)
  await settle()
  expect(text()).toContain("Could not reach GitHub")
  expect(text()).not.toContain("Early")
})
test("the diff tab gets the last read and its age, even while the panel reads the PR again", async () => {
  const { env, panel } = reader()
  expect(panel.known(pr)).toBeUndefined()
  await panel.load(pr)
  const at = env.now
  expect(panel.known(pr)).toEqual({ pr, at })
  expect(panel.known({ ...pr, number: 18 })).toBeUndefined()
  env.now += 60000
  const read = Promise.withResolvers()
  env.read = () => read.promise
  const again = panel.load(pr, true)
  expect(panel.known(pr)).toEqual({ pr, at })
  read.reject(Error("offline"))
  await again
  expect(panel.known(pr)).toEqual({ pr, at: -Infinity })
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
  const buttons = busyButtons()
  expect(toolButton(false, buttons, action)).toEqual({ type: "button", args: [action] })
  expect(toolButton(true, buttons, action)).toEqual({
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
    FocusChanged: signal(),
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

/** GitHub's copy of one comment, refusing a write that expects other text. */
function savedComment(env, body) {
  const github = { body, held: undefined }
  const rpc = async (method, input) => {
    if (method === "githubPullRequest") return env.rpc(method, input)
    await github.held
    if (input.expected !== github.body) return { ok: false, output: "The comment changed on GitHub." }
    if (method === "githubEditComment") github.body = input.body.trimEnd()
    else {
      const boxes = [...github.body.matchAll(/\[[ x]\]/g)]
      const at = boxes[input.index].index + 1
      github.body = github.body.slice(0, at) + (input.checked ? "x" : " ") + github.body.slice(at + 1)
    }
    env.latest = { ...pr, conversation: [said("list", github.body)] }
    return { ok: true, output: "" }
  }
  env.latest = { ...pr, conversation: [said("list", body)] }
  env.shown = structuredClone(env.latest)
  return { github, rpc }
}
test("boxes ticked while an earlier one is still saving are all saved", async () => {
  const { env, write } = dialog()
  const { github, rpc } = savedComment(env, "- [ ] One\n- [ ] Two\n- [ ] Three")
  const { task } = commentActions(rpc, write.open, () => [], write.editing)
  const held = Promise.withResolvers()
  github.held = held.promise
  for (const index of [0, 1, 2]) task(env.shown, env.shown.conversation[0], true)(index)()
  held.resolve()
  await settle()
  expect(env.toasts).toEqual([])
  expect(github.body).toBe("- [x] One\n- [x] Two\n- [x] Three")
  expect(env.shown.conversation[0].body).toBe(github.body)
})
test("a box ticked before an edit was saved is refused, since the edit can move the items", async () => {
  const { env, write, show } = dialog()
  const { github, rpc } = savedComment(env, "- [ ] One\n- [ ] Two")
  const { task } = commentActions(rpc, write.open, () => [], write.editing)
  const comment = env.shown.conversation[0]
  const rows = { ...env.shown, threads: [{ ...thread, id: "list" }] }
  write.open(rows, { ...edit(rpc, comment, false), inline: "reply:thread" })
  await settle()
  show(rows)("loom-write-body").editor.SetText("- [ ] New\n- [ ] One\n- [ ] Two")
  const held = Promise.withResolvers()
  github.held = held.promise
  show(rows)("loom-write-confirm").onPress()
  task(env.shown, comment, true)(0)()
  held.resolve()
  await settle()
  expect(github.body).toBe("- [ ] New\n- [ ] One\n- [ ] Two")
  expect(env.toasts).toEqual(["Updated on GitHub", "Error: The comment changed on GitHub."])
  task(env.shown, env.shown.conversation[0], true)(1)()
  await settle()
  expect(github.body).toBe("- [ ] New\n- [x] One\n- [ ] Two")
})
test("a saved edit shows at once and can be edited again, but someone else's change is still refused", async () => {
  const { env, write, show } = dialog()
  const { github, rpc } = savedComment(env, "First")
  const change = async (text) => {
    write.open(env.shown, { ...edit(rpc, env.shown.conversation[0], false), inline: "reply:thread" })
    await settle()
    show(env.shown)("loom-write-body").editor.SetText(text)
    show(env.shown)("loom-write-confirm").onPress()
    await settle()
    return env.shown.conversation[0].body
  }
  expect(await change("Second\n")).toBe("Second")
  expect(await change("Third")).toBe("Third")
  expect(github.body).toBe("Third")
  github.body = "Theirs"
  env.latest = { ...pr, conversation: [said("list", "Theirs")] }
  expect(await change("Fourth")).toBe("Third")
  expect(show(env.shown)("loom-write-error")).toBeDefined()
  expect(github.body).toBe("Theirs")
})
test("a deleted comment leaves the screen at once, with its thread when it was the only one", () => {
  const shown = { ...structuredClone(pr), conversation: [said("one"), said("two")] }
  edit(async () => {}, said("one"), true).applied(shown, "")
  expect(shown.conversation.map((c) => c.id)).toEqual(["two"])
  edit(async () => {}, thread.comments[0], true, thread).applied(shown, "")
  expect(shown.threads).toEqual([])
})

test("an approval asks you to look at commits that arrived since you opened the PR, once", async () => {
  for (const id of ["approve", "request"]) {
    const { ctx, env, panel, render } = reader()
    await panel.load(pr)
    env.latest = { ...pr, headSha: "c".repeat(40) }
    await panel.load(pr, true)
    const press = () => find(render(), "loom-detail-" + id).onPress()
    let dialogs = 0
    env.opening = () => dialogs++
    press()
    expect(env.toasts).toEqual(["The pull request has changed"])
    expect(dialogs).toBe(0)
    expect(env.actions[0].label).toBe("Review changes")
    env.actions[0].run()
    expect(env.opened).toEqual(["changes/example/demo/17"])
    // The diff can still fail to load.
    press()
    expect(env.toasts).toHaveLength(2)
    expect(dialogs).toBe(0)
    markDiff(ctx, env.latest, "shown")
    press()
    expect(env.toasts).toHaveLength(2)
    expect(dialogs).toBe(1)
    env.latest = { ...pr, headSha: "d".repeat(40) }
    await panel.load(pr, true)
    press()
    expect(env.toasts).toHaveLength(3)
  }
})
test("a diff that couldn't be loaded offers to review its commit anyway, but one still loading doesn't", async () => {
  for (const id of ["approve", "request"]) {
    const { ctx, env, panel, render } = reader()
    await panel.load(pr)
    env.latest = { ...pr, headSha: "c".repeat(40) }
    await panel.load(pr, true)
    let dialogs = 0
    env.opening = () => dialogs++
    const offered = () => {
      env.actions.length = 0
      find(render(), "loom-detail-" + id).onPress()
      return env.actions.map((action) => action.label)
    }
    for (const state of [undefined, "loading"]) {
      if (state) markDiff(ctx, env.latest, state)
      expect(offered()).toEqual(["Review changes"])
    }
    markDiff(ctx, env.latest, "failed")
    expect(offered()).toEqual(["Review changes", "Review anyway"])
    expect(env.described.at(-1)).toContain("ccccccc")
    expect(dialogs).toBe(0)
    env.actions[1].run()
    expect(dialogs).toBe(1)
  }
})
test("a reply GitHub may have posted keeps its text, isn't called failed and reads the PR again", async () => {
  const lost = "GitHub didn't confirm the comment. It may have been posted."
  const { ctx, env } = host()
  let refreshes = 0
  const write = writeDialog(
    ctx,
    env.rpc,
    () => {},
    () => refreshes++,
    () => !env.hidden,
  )
  const form = (key) => {
    const rows = [{ id: "thread:footer", reply: "reply:thread", render: () => [] }]
    write.inline(pr, rows)
    return find(
      rows.flatMap((row) => row.render()),
      key,
    )
  }
  const intent = { ...compose(env.rpc, pr, thread), write: async () => ({ ok: false, output: lost }) }
  write.open(pr, intent)
  form("loom-write-body").editor.SetText("My reply")
  form("loom-write-confirm").onPress()
  await settle()
  expect(refreshes).toBe(1)
  expect(form("loom-write-body").editor.Text()).toBe("My reply")
  expect(form("loom-write-confirm").disabled).toBe(false)
  expect(env.toasts).toEqual([])
  write.open(pr, { ...intent, direct: true, target: "other", draft: undefined })
  await settle()
  expect(refreshes).toBe(2)
  expect(env.toasts).toEqual([lost])
})
test("an interrupted Request changes summary is there from another session, and a comment isn't", async () => {
  const { env, write, ctx } = dialog()
  let open = false
  ctx.services.Dialog = {
    IsOpen: () => open,
    AnyOpen: () => open,
    Close: () => (open = false),
    Open: () => (open = true),
  }
  const { decision } = require("../../gui/pr-decisions")
  const session = (id) => {
    ctx.services.Sessions.Routed = () => ({ id, serverId: "local", directory: "" })
    ctx.services.Sessions.RoutedChanged.Fire()
  }
  const text = (intent, value) => {
    write.open(pr, intent)
    if (value) ctx.editor.SetText(value)
    return ctx.editor.Text()
  }
  const request = decision(env.rpc, pr, true)
  expect(text(request, "Please split this")).toBe("Please split this")
  session("two")
  expect(text(request)).toBe("Please split this")
  session("three")
  expect(text(compose(env.rpc, pr), "Hello")).toBe("Hello")
  session("four")
  expect(text(compose(env.rpc, pr))).toBe("")
})
test("an inline edit whose comment changed on GitHub can discard its draft and start again", async () => {
  const { env, write } = dialog()
  const comment = said("mine", "First")
  const start = (body) => write.open(pr, edit(env.rpc, { ...comment, body }, false, thread))
  start("First")
  const row = write.editing()
  const nodes = () => {
    const rows = [{ id: row, render: () => [] }]
    write.inline(pr, rows)
    return (key) =>
      find(
        rows.flatMap((item) => item.render()),
        key,
      )
  }
  nodes()("loom-write-body").editor.SetText("My draft")
  expect(nodes()("loom-write-discard")).toBeUndefined()
  nodes()("loom-write-cancel").onPress()
  start("Changed on GitHub")
  expect(nodes()("loom-write-confirm").disabled).toBe(true)
  nodes()("loom-write-discard").onPress()
  expect(write.editing()).toBe("")
  start("Changed on GitHub")
  expect(nodes()("loom-write-body").editor.Text()).toBe("Changed on GitHub")
  expect(nodes()("loom-write-confirm").disabled).toBe(false)
})
test("the panel keeps its PR when the window moves to another server, and reads it again after a local restart", async () => {
  const { ctx, env, panel, text } = reader()
  await panel.load(pr)
  let reads = 0
  env.read = async () => (reads++, { status: "ok", pr: { ...pr, title: "After restart" } })
  env.server = "remote"
  for (const connected of [true, false]) {
    ctx.services.Server.Connected.Fire(connected)
    expect(text()).not.toContain("Loading pull request")
  }
  expect(reads).toBe(0)
  env.restarted.Fire()
  await settle()
  expect(reads).toBe(1)
  expect(text()).toContain("After restart")
})
test("a folder still has a renamed repository's PR, whether a link used its old or new name", async () => {
  for (const repo of ["example/before", "example/demo"]) {
    for (const [origin, matches] of [
      ["example/demo", true],
      ["example/other", false],
    ]) {
      const { ctx, env, data, panel } = reader()
      data.git.set("/work", { directory: "/work", branch: "main" })
      ctx.services.Sessions.Routed = () => ({ id: "one", serverId: "local", directory: "/work" })
      env.repos = { "/work": origin }
      env.latest = { ...pr, repo, localBranch: "topic" }
      await panel.load(env.latest)
      const render = () => JSON.stringify(panel.render(env.latest, "pr", undefined, 600))
      render()
      await settle()
      expect(render().includes("loom-detail-checkout")).toBe(matches)
    }
  }
})
