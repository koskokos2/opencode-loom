import { afterEach, expect, test } from "bun:test"
import { createChannel } from "../../src/changes-panel/channel"
import { host, loadGui, signal, tasks } from "../support/native-host"

const [one, two, base] = ["a", "d", "b"].map((letter) => letter.repeat(40))
const ref = { repo: "example/demo", number: 17 }
const details = { ...ref, id: "PR", viewer: "viewer", branch: "topic", base: "main", baseSha: base, state: "OPEN" }
let timers
afterEach(() => timers?.restore())

/** Git changes or a PR's diff tab in a window, with this test standing in for the page. */
async function open({
  tab = "changes/example/demo/17",
  clone = false,
  browser = true,
  read = true,
  panel: known,
} = {}) {
  timers = tasks()
  const { installChanges } = loadGui("changes.js")
  const { reviewedRevisions } = require("../../gui/pr-revision.js")
  const { ctx } = host({ routed: { id: "one", directory: "/repo", serverId: "local" } })
  const toasts = []
  ctx.services.Toast.Show = (toast) => toasts.push(toast)
  const env = {
    head: one,
    toasts,
    shown: "visible",
    panel: known && { pr: known, at: 0 },
    files: true,
    got: [],
    frames: [],
  }
  const { services } = ctx
  ctx.FocusChanged = signal()
  services.Layout.PanelState = () => env.shown
  services.Theme = { Changed: signal(), IsDark: () => true, Resolve: String, Font: String }
  services.Embeds = {
    Changed: signal(),
    Message: signal(),
    Available: () => browser,
    CreateAsync: async () => "embed",
    State: () => ({ url: "about:blank", status: "ready", loading: false }),
    EvalAsync: async () => true,
    Close() {},
    PostMessage: (_, frame) => (env.page ? env.page.receive(frame) : env.frames.push(frame), true),
  }
  const pr = () => ({ ...details, headSha: env.head, baseSha: env.base ?? base })
  const commits = () => ({ from: base, head: env.head, baseSha: base, commits: [{ sha: env.head }] })
  const replies = {
    githubPullRequestSummary: () => ({ status: "ok", pr: pr() }),
    githubPullRequest: () => ({ status: "ok", pr: pr() }),
    githubFolderRepos: () => ({ repos: {}, remotes: clone ? { "/repo": [ref.repo] } : {} }),
    githubPrFiles: () => (env.files ? { ok: true, headSha: env.head, files: [] } : { ok: false, files: [] }),
    gitFetchPr: (input) => env.fetch?.() ?? { ok: true, head: input.headSha },
    gitCommits: commits,
    gitCompare: () => ({}),
    gitRangeFiles: () => env.range?.() ?? { files: env.many ?? [], total: 0 },
  }
  const data = {
    rpc: async (method, input) => replies[method](input),
    prs: new Map([["/repo", { ...pr(), state: "open" }]]),
    git: new Map([["/repo", { branch: "topic" }]]),
    projects: () => [],
    prefs: { options: () => ({ hidden: new Set() }) },
    openIn: { changed: signal(), describe() {} },
    changes: { onOpen() {}, take() {}, takeJump() {}, pendingJump() {} },
    refreshBranches() {},
  }
  let panel
  const panels = { register: (spec) => (panel = spec), exit() {} }
  const git = { failures: new Map(), changed: signal() }
  installChanges(ctx, data, git, panels, { known: () => env.panel, seen() {}, afterWrite() {} })
  const props = { sessionId: "one", directory: "/repo", instance: tab, active: true }
  const reviewed = reviewedRevisions(ctx, () => {})
  // Whoever opens the PR panel has seen the commits the PR had then.
  if (read) reviewed.look(pr())
  panel.focus(props)
  panel.render(props)
  await timers.settle()
  const actions = () => {
    toasts.length = 0
    if (!reviewed.outdated(pr(), () => {})) return "approves"
    return toasts[0].actions.map((action) => action.label)
  }
  if (!browser) return { env, actions, look: () => reviewed.look(pr()) }
  const { scope } = env.frames.at(-1)
  services.Embeds.Message.Fire("embed", { kind: "ready", v: 1, scope })
  env.page = createChannel(scope, {
    post: (frame) => (services.Embeds.Message.Fire("embed", frame), true),
    receive: (body) => env.got.push(body),
    fail() {},
    delay: () => () => {},
  })
  await timers.settle()
  let id = 0
  return {
    env,
    data,
    send: async (body) => {
      env.page.send(body)
      await timers.settle()
    },
    async read(method, input) {
      env.page.send({ kind: "read", sessionId: "one", id: ++id, method, input })
      await timers.settle()
      return id
    },
    async push() {
      env.head = two
      data.prs.set("/repo", { ...pr(), state: "open" })
      await this.send({ kind: "refreshPr" })
      return env.got.findLast((body) => body.kind === "prUpdate")
    },
    async leaveAndReturn() {
      env.shown = "visible"
      panel.focus(props)
      await timers.settle()
    },
    actions,
    look: () => reviewed.look(pr()),
    approves: () => actions() === "approves",
  }
}
/** The list of files the page asks for when it shows a comparison. */
const range = (to) => ["gitRangeFiles", { directory: "/repo", from: base, to }]

test("new commits only count as reviewed once their diff is shown, from a clone or from GitHub", async () => {
  for (const clone of [true, false]) {
    const tab = await open({ clone })
    const show = async (head) => {
      if (!clone) return tab.read("githubPrFiles", ref)
      await tab.read("gitCommits", { directory: "/repo", head })
      await tab.read(...range(head))
    }
    await show(one)
    expect(tab.approves()).toBe(true)
    const offer = await tab.push()
    expect(offer.pr.headSha).toBe(two)
    expect(tab.approves()).toBe(false)
    await tab.send({ kind: "prShown", id: offer.id })
    expect(tab.approves()).toBe(false)
    await show(two)
    expect(tab.approves()).toBe(true)
  }
})

test("a diff that failed to load, or loaded behind another tab, hasn't been looked at", async () => {
  const tab = await open()
  const offer = await tab.push()
  await tab.send({ kind: "prShown", id: offer.id })
  tab.env.files = false
  await tab.read("githubPrFiles", ref)
  expect(tab.approves()).toBe(false)
  tab.env.files = true
  tab.env.page.send({ kind: "read", sessionId: "one", id: 9, method: "githubPrFiles", input: ref })
  tab.env.shown = "listed"
  await timers.settle()
  expect(tab.approves()).toBe(false)
  await tab.leaveAndReturn()
  expect(tab.approves()).toBe(true)
})

test("the branch's commits in Git changes count for its PR", async () => {
  const tab = await open({ tab: "changes" })
  await tab.push()
  await tab.read("gitCommits", { directory: "/repo" })
  expect(tab.approves()).toBe(false)
  await tab.read(...range(two))
  expect(tab.approves()).toBe(true)
})

test("a diff of another commit, seen before the PR was opened, doesn't stand in the way of reading the PR", async () => {
  const tab = await open({ tab: "changes", read: false })
  await tab.read("gitCommits", { directory: "/repo" })
  await tab.read(...range(one))
  tab.env.head = two
  tab.look()
  expect(tab.approves()).toBe(true)
})

test("one commit, or the branch against another base, isn't the PR's whole diff", async () => {
  for (const tabId of ["changes", undefined]) {
    const tab = await open({ tab: tabId, clone: true })
    await tab.push()
    const offer = tab.env.got.findLast((body) => body.kind === "prUpdate")
    if (offer) await tab.send({ kind: "prShown", id: offer.id })
    await tab.read("gitCommits", { directory: "/repo", head: tabId ? undefined : two })
    await tab.read("gitRangeFiles", { directory: "/repo", from: two + "^", to: two })
    expect(tab.actions()).toEqual(["Review changes"])
    await tab.read(...range(two))
    expect(tab.approves()).toBe(true)
  }
  const tab = await open({ tab: "changes" })
  await tab.push()
  tab.data.prs.set("/repo", { ...details, headSha: two, baseSha: "e".repeat(40), state: "open" })
  await tab.read("gitCommits", { directory: "/repo" })
  await tab.read(...range(two))
  expect(tab.approves()).toBe(false)
})

test("a diff GitHub refuses, or one too large for the page, can be reviewed unseen until it loads", async () => {
  for (const clone of [true, false]) {
    const tab = await open({ clone })
    const offer = await tab.push()
    await tab.send({ kind: "prShown", id: offer.id })
    if (clone) await tab.read("gitCommits", { directory: "/repo", head: two })
    const show = () => (clone ? tab.read(...range(two)) : tab.read("githubPrFiles", ref))
    expect(tab.actions()).toEqual(["Review changes"])
    if (clone) tab.env.many = [{ path: "x".repeat(25 * 1024 * 1024) }]
    else tab.env.files = false
    await show()
    expect(tab.actions()).toEqual(["Review changes", "Review anyway"])
    expect(tab.env.toasts[0].description).toContain(two.slice(0, 7))
    tab.env.many = undefined
    tab.env.files = true
    await show()
    expect(tab.approves()).toBe(true)
  }
})

test("a diff that is still loading isn't one that couldn't be loaded, even after the page gave up", async () => {
  const tab = await open({ clone: true })
  const offer = await tab.push()
  await tab.send({ kind: "prShown", id: offer.id })
  await tab.read("gitCommits", { directory: "/repo", head: two })
  const slow = Promise.withResolvers()
  tab.env.range = () => slow.promise
  const id = await tab.read(...range(two))
  expect(tab.actions()).toEqual(["Review changes"])
  await tab.send({ kind: "cancel", sessionId: "one", id })
  expect(tab.actions()).toEqual(["Review changes"])
  slow.resolve({ files: [], total: 0 })
  await timers.settle()
  expect(tab.actions()).toEqual(["Review changes", "Review anyway"])
})

test("new commits the clone can't fetch, or a page that can't start, can be reviewed unseen", async () => {
  const tab = await open({ clone: true })
  tab.env.fetch = () => ({ ok: false })
  await tab.push()
  expect(tab.env.got.some((body) => body.kind === "prFailed")).toBe(true)
  expect(tab.actions()).toEqual(["Review changes", "Review anyway"])
  timers.restore()
  const none = await open({ browser: false, panel: { ...details, headSha: two } })
  none.env.head = two
  expect(none.actions()).toEqual(["Review changes", "Review anyway"])
})

test("a diff seen under a repository's new name counts for its PR opened under the old one", async () => {
  const tab = await open({ tab: "changes/example/renamed/17" })
  tab.env.head = two
  await tab.read("githubPrFiles", { ...ref, repo: "example/renamed" })
  expect(tab.approves()).toBe(true)
})

test("a tab still on older commits doesn't undo having looked at the newer ones", () => {
  const { reviewedRevisions, markDiff } = require("../../gui/pr-revision.js")
  const { ctx } = host()
  const reviewed = reviewedRevisions(ctx, () => {})
  markDiff(ctx, { ...ref, headSha: two }, "shown")
  markDiff(ctx, { ...ref, headSha: one }, "shown")
  expect(reviewed.outdated({ ...ref, headSha: two })).toBe(false)
  expect(reviewed.outdated({ ...ref, headSha: "e".repeat(40) })).toBe(true)
})
