import { afterEach, expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"
import { localSource, sources, workingBase } from "../../gui/changes-source"
import { lastTurn, turnFiles } from "../../gui/changes-turn"
import { isTurn } from "../../src/changes-panel/page-state"
import { asDesktop, tasks } from "../support/tasks"

const binding = { directory: "session", sessionId: "session-1", tab: "changes/example/demo/17" }
test("Commits follows a matching PR target, then the saved checkout base, then Git defaults", () => {
  const pull = { branch: "topic", base: "next", baseSha: "a".repeat(40), state: "draft" }
  const data = { prs: new Map([["checkout", pull]]), git: new Map([["checkout", { branch: "topic" }]]) }
  const saved = [{ directory: "checkout", branch: "topic", base: "release" }]
  expect(workingBase(data, "checkout", undefined, saved)).toEqual({ base: "next", baseSha: pull.baseSha })
  expect(workingBase(data, "checkout", "", saved)).toBeUndefined()
  expect(workingBase(data, "checkout", "other", saved)).toBeUndefined()
  expect(workingBase(data, "other", "topic", saved)).toBeUndefined()
  pull.state = "merged"
  expect(workingBase(data, "checkout", "topic", saved)).toEqual({ base: "release" })
})
const pr = {
  repo: "example/demo",
  number: 17,
  base: "main",
  branch: "feature",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
}
const commits = { from: "c".repeat(40), head: pr.headSha, baseSha: pr.baseSha, commits: [{ sha: pr.headSha }] }
const get = async (method) =>
  ({ githubPullRequest: { status: "ok", pr }, gitFetchPr: { ok: true, head: pr.headSha }, gitCommits: commits })[method]
const repo = ["example/demo"]
let timers
afterEach(() => timers?.restore())
/** Opens a PR tab over a fake server; `state` can change while it's open. */
async function open(state) {
  const tab = { calls: [], toasts: [], sent: [] }
  let now = 0
  let focus
  timers = tasks()
  const ctx = {
    FocusChanged: { Connect: (listener) => (focus = listener) },
    services: {
      Toast: { Error: (title) => tab.toasts.push(title) },
      Layout: { PanelState: () => (state.covered ? "listed" : "visible") },
      System: { Now: () => now },
    },
  }
  const data = {
    projects: () => [{ directories: ["other", "clone", "fork", "session"] }],
    prefs: { options: () => ({ hidden: new Set(state.hidden) }) },
    git: { get: (path) => ({ branch: state.branches?.[path] }) },
    rpc: asDesktop(async (method, input) => {
      tab.calls.push(method)
      if (state.offline) throw Error("offline")
      if (method === "githubPullRequestSummary") return state.noSummary ? {} : { pr: { ...pr, ...state.pr } }
      if (method === "githubPullRequest") {
        await state.details
        return { status: "ok", pr: { ...pr, ...state.pr } }
      }
      if (method === "githubFolderRepos") return { repos: {}, remotes: state.remotes ?? {} }
      if (method === "gitFetchPr")
        return { ok: !state.stale && !(state.gone && input.headSha.startsWith(state.gone)), head: input.headSha }
      if (method === "gitCompare") {
        const branch = state.checkedOut ?? state.branches?.[input.directory]
        return { ahead: 0, behind: state.behind ?? 0, ...(branch ? { branch } : {}) }
      }
      return { ...commits, head: input.head, baseSha: input.baseSha }
    }),
  }
  tab.seen = []
  const source = sources(
    ctx,
    data,
    (_, message) => !!tab.sent.push(message),
    (read) => tab.seen.push(read.headSha),
    () => state.panel,
  )
  const settle = () => new Promise((resolve) => setTimeout(resolve))
  const ready = () => new Promise((resolve) => source.ready(binding, resolve))
  const shown = await ready()
  await settle()
  return Object.assign(tab, {
    source,
    shown,
    settle,
    /** Leaves for another tab or session and comes back. */
    async reopen() {
      source.reset()
      tab.calls.length = tab.sent.length = 0
      const next = await ready()
      return { shown: next, before: [...tab.calls] }
    },
    from: shown.source?.directory,
    pass: (ms) => (now += ms),
    async tick() {
      now += 30000
      timers.step()
      await settle()
    },
    async focus(value) {
      focus(value)
      await settle()
    },
  })
}
const reads = (tab) => tab.calls.filter((method) => method === "githubPullRequest").length
const pushed = { headSha: "d".repeat(40) }
test("a PR tab reads a matching clone on its branch, then the session's folder, then any other clone", async () => {
  const all = { session: repo, clone: repo, fork: repo }
  const from = async (state) => (await open(state)).from
  expect(await from({ remotes: all, branches: { session: "feature", clone: "feature" } })).toBe("session")
  expect(await from({ remotes: all, branches: { session: "main", fork: "feature" } })).toBe("fork")
  expect(await from({ remotes: all, branches: { fork: "feature" }, hidden: ["fork"] })).toBe("session")
  expect(await from({ remotes: { clone: ["me/demo", "Example/Demo"] } })).toBe("clone")
})
test("a missing or changed clone falls back to the verified GitHub review, never another PR", async () => {
  const lookup = ["githubPullRequestSummary", "githubFolderRepos"]
  for (const [state, detail, calls] of [
    [{ remotes: { session: ["example/other"] } }, pr, lookup],
    [{ remotes: { session: repo }, stale: true }, pr, [...lookup, "gitFetchPr"]],
    [{ remotes: { session: repo }, pr: { number: 99 } }, undefined, ["githubPullRequestSummary", "githubPullRequest"]],
  ]) {
    const tab = await open(state)
    expect(tab.shown).toEqual({ source: undefined, pr: detail })
    expect(tab.calls).toEqual(calls)
  }
})
test("new commits are fetched before they're offered, and the page decides when to move", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  await tab.tick()
  expect(tab.sent).toEqual([])
  state.pr = pushed
  await tab.tick()
  expect(tab.calls.slice(-4)).toEqual(["githubFolderRepos", "gitFetchPr", "gitCommits", "gitCompare"])
  expect(tab.sent).toMatchObject([
    { kind: "prUpdate", id: 1, pr: { ...pushed, comparison: { directory: "session", ...pushed } } },
  ])
  // Waiting for the page doesn't repeat the offer.
  await tab.tick()
  expect(tab.sent).toHaveLength(1)
  expect(tab.source.accept(binding, 7)).toBeUndefined()
  expect(tab.source.accept(binding, 1).source).toMatchObject(pushed)
  expect(tab.source.accept(binding, 1)).toBeUndefined()
})
test("a PR read by the PR panel is offered when the diff comes back on screen", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  state.covered = true
  state.pr = pushed
  tab.source.observe({ ...pr, ...pushed, number: 18 })
  await tab.settle()
  tab.source.observe({ ...pr, ...pushed })
  await tab.settle()
  expect(reads(tab)).toBe(1)
  expect(tab.calls.filter((method) => method === "gitFetchPr")).toHaveLength(2)
  expect(tab.sent).toEqual([])
  state.covered = false
  tab.source.focus(binding)
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", id: 1 }])
})
test("commits that can't be fetched keep the current diff and are tried again", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  Object.assign(state, { pr: pushed, stale: true })
  await tab.tick()
  expect(tab.sent).toEqual([{ kind: "prFailed" }])
  expect(tab.toasts).toEqual([])
  await tab.source.refresh(binding)
  expect(tab.toasts.splice(0)).toEqual(["Could not load the new commits for #17. Try again."])
  state.stale = false
  await tab.tick()
  expect(tab.sent.at(-1)).toMatchObject({ kind: "prUpdate", pr: pushed })
  state.offline = true
  await tab.source.refresh(binding)
  expect(tab.toasts).toEqual(["Could not refresh #17 from GitHub. Try again."])
})
test("GitHub's diff moves to a clone once one appears", async () => {
  const state = { remotes: {} }
  const tab = await open(state)
  state.remotes = { clone: repo }
  await tab.tick()
  expect(tab.sent).toEqual([])
  await tab.source.refresh(binding)
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: { comparison: { directory: "clone" } } }])
})
test("the page hears how far the folder's own branch is behind, only on the PR's branch", async () => {
  const state = { remotes: { session: repo }, branches: { session: "feature" }, behind: 3 }
  const tab = await open(state)
  expect(tab.sent).toEqual([{ kind: "prBehind", behind: 3 }])
  state.behind = 0
  tab.source.folderChanged("other")
  tab.source.folderChanged("session")
  await tab.settle()
  expect(tab.sent).toEqual([
    { kind: "prBehind", behind: 3 },
    { kind: "prBehind", behind: 0 },
  ])
  for (const other of [{ branches: { session: "main" } }, { pr: { fork: true } }])
    expect((await open({ ...state, behind: 3, ...other })).sent).toEqual([])
})
test("a clone that couldn't be read at first is tried again without being asked", async () => {
  const state = { remotes: { session: repo }, stale: true }
  const tab = await open(state)
  expect(tab.from).toBeUndefined()
  await tab.tick()
  expect(tab.sent).toEqual([])
  state.stale = false
  await tab.tick()
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: { comparison: { directory: "session" } } }])
})
test("Refresh pressed during a background check still runs and reports", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  state.offline = true
  tab.source.observe({ ...pr, ...pushed })
  await tab.source.refresh(binding)
  await tab.settle()
  expect(tab.toasts).toEqual(["Could not refresh #17 from GitHub. Try again."])
})
test("a late read from the PR panel can't move the diff back to older commits", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  state.pr = pushed
  await tab.tick()
  tab.source.accept(binding, 1)
  tab.sent.length = 0
  tab.source.observe(pr)
  await tab.settle()
  expect(tab.sent).toEqual([])
})
test("switching the folder to another branch clears its behind count, whatever the sidebar last read", async () => {
  const state = { remotes: { session: repo }, branches: { session: "feature" }, behind: 3 }
  const tab = await open(state)
  state.checkedOut = "main"
  tab.source.folderChanged("session")
  await tab.settle()
  expect(tab.sent.at(-1)).toEqual({ kind: "prBehind", behind: 0 })
})
test("the PR panel hears about newer commits, and its own reads spare the diff a check", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  state.pr = pushed
  await tab.tick()
  expect(tab.seen).toEqual([pushed.headSha])
  const before = reads(tab)
  tab.pass(25000)
  tab.source.observe({ ...pr, ...pushed })
  tab.pass(-25000)
  await tab.tick()
  expect(reads(tab)).toBe(before)
  await tab.tick()
  expect(reads(tab)).toBe(before + 1)
})
test("nothing is checked while Desktop is in the background", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  await tab.focus(false)
  const before = tab.calls.length
  await tab.tick()
  expect(tab.calls).toHaveLength(before)
  await tab.focus(true)
  expect(tab.calls.length).toBeGreaterThan(before)
})
test("the diff opens from what the PR panel just read, and still checks for commits after it", async () => {
  const state = { remotes: { session: repo }, panel: { pr, at: 0 } }
  const tab = await open(state)
  expect(tab.shown.source).toMatchObject({ headSha: pr.headSha })
  expect(reads(tab)).toBe(0)
  state.pr = pushed
  await tab.tick()
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: pushed }])
})
test("the diff never waits for the full details, only checks against them", async () => {
  const slow = { remotes: { session: repo }, details: new Promise(() => {}) }
  const first = await open(slow)
  expect(first.shown.source).toMatchObject({ headSha: pr.headSha })
  expect(reads(first)).toBe(0)

  // An old read still opens the diff, which then moves to anything newer.
  const old = { remotes: { session: repo }, panel: { pr, at: -Infinity }, pr: pushed }
  const tab = await open(old)
  expect(tab.shown.source).toMatchObject({ headSha: pr.headSha })
  expect(reads(tab)).toBe(1)
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: pushed }])
})
test("a server without the faster read falls back to the full details", async () => {
  const tab = await open({ remotes: { session: repo }, noSummary: true })
  expect(tab.shown.source).toMatchObject({ headSha: pr.headSha })
  expect(reads(tab)).toBe(1)
})
test("a PR that moved after the panel read it is read again rather than losing its clone", async () => {
  const state = { remotes: { session: repo }, panel: { pr: { ...pr, headSha: "e".repeat(40) }, at: 0 }, gone: "e" }
  const tab = await open(state)
  expect(tab.calls.filter((method) => method === "githubPullRequestSummary")).toHaveLength(1)
  expect(reads(tab)).toBe(0)
  expect(tab.shown.source).toMatchObject({ headSha: pr.headSha })
})
test("coming back to a diff shows it at once, then moves to anything newer", async () => {
  const state = { remotes: { session: repo } }
  const tab = await open(state)
  const quick = await tab.reopen()
  expect(quick.before).toEqual(["gitCompare"])
  expect(quick.shown).toEqual(tab.shown)
  await tab.settle()
  expect(reads(tab)).toBe(0)

  state.pr = pushed
  tab.pass(60000)
  const later = await tab.reopen()
  expect(later.shown).toEqual(tab.shown)
  await tab.settle()
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: pushed }])

  // The page left before taking those commits, so they're offered again.
  await tab.reopen()
  await tab.settle()
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: pushed }])
  tab.source.accept(binding, tab.sent[0].id)
  expect((await tab.reopen()).shown.source).toMatchObject(pushed)
})
test("coming back finds another clone when the folder is gone, and doesn't keep a clone that failed", async () => {
  const state = { remotes: { session: repo, clone: repo } }
  const tab = await open(state)
  state.remotes = { clone: repo }
  tab.pass(60000)
  await tab.reopen()
  await tab.settle()
  expect(tab.sent).toMatchObject([{ kind: "prUpdate", pr: { comparison: { directory: "clone" } } }])

  const broken = { remotes: { session: repo }, stale: true }
  const failed = await open(broken)
  expect(failed.from).toBeUndefined()
  broken.stale = false
  expect((await failed.reopen()).shown.source).toMatchObject({ directory: "session" })
})
test("a local PR comparison requires the selected clone and matching head and base", async () => {
  const load = (rpc) => localSource(rpc, pr, "clone", () => true)
  await expect(load(async (m) => (m === "gitFetchPr" ? { ok: true, head: "different" } : get(m)))).rejects.toThrow(
    "revision",
  )
  await expect(load(async (m) => (m === "gitCommits" ? { ...commits, baseSha: "different" } : get(m)))).rejects.toThrow(
    "commits",
  )
  let active = true
  const cancelled = await localSource(
    async (m) => {
      active = false
      return get(m)
    },
    pr,
    "clone",
    () => active,
  )
  expect(cancelled).toBeUndefined()
  const source = await load(get)
  const calls = []
  const replies = []
  const bridge = changesReads(
    async (method, input) => {
      calls.push([method, input])
      return { files: [{ path: "file" }] }
    },
    binding,
    (r) => {
      replies.push(r)
      return true
    },
    { source },
  )
  let id = 0
  const read = (method, input) =>
    bridge.receive({
      kind: "read",
      sessionId: binding.sessionId,
      id: ++id,
      method,
      input: { directory: "clone", ...input },
    })
  await read("gitChanges")
  await read("gitCommits", { head: "other" })
  await read("gitCommits", { head: pr.headSha, directory: "session" })
  await read("gitFetchPr", pr)
  await read("lastTurn")
  expect(replies.every((r) => r.error)).toBe(true)
  await read("gitCommits", { head: pr.headSha })
  expect(replies.at(-1).value).toEqual(commits)
  const range = { from: commits.from, to: commits.head }
  await read("gitRangeFiles", range)
  expect(bridge.canOpen("file")).toBe(false)
  await read("gitFileDiff", { ...range, path: "file", mode: "unstaged" })
  await read("gitFileDiff", { ...range, path: "file", mode: "range" })
  expect(calls.map(([m]) => m)).toEqual(["gitRangeFiles", "gitFileDiff"])
  expect(calls[1][1]).toMatchObject({ directory: "clone", ...range, path: "file" })
  // After a push, files on screen can be read at the new range before its list is asked for.
  const head = "d".repeat(40)
  bridge.update({ source: { ...source, headSha: head, commits: { ...commits, head, commits: [{ sha: head }] } } })
  await read("gitCommits", { head: pr.headSha })
  expect(replies.at(-1).error).toBeTruthy()
  await read("gitCommits", { head })
  calls.length = 0
  const next = { from: commits.from, to: head }
  await read("gitFileDiff", { ...next, path: "file", mode: "range" })
  expect(replies.at(-1).error).toBeUndefined()
  expect(calls.map(([m]) => m)).toEqual(["gitRangeFiles", "gitFileDiff"])
  await read("gitFileDiff", { ...range, path: "file", mode: "range" })
  expect(replies.at(-1).error).toBeTruthy()
})
test("last turn ignores truncation markers and cannot read another routed session", async () => {
  const json = {
    data: [
      { file: "file", patch: "+ok", status: "added", additions: 1 },
      { more: true, file: "more", patch: "" },
      null,
    ],
  }
  const files = turnFiles(json)
  expect(files).toEqual([{ path: "file", patch: "+ok", status: "A", added: 1, deleted: 0 }])
  expect(isTurn(files)).toBe(true)
  expect(isTurn(json.data)).toBe(false)
  const calls = []
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: "one", serverId: "local" }) },
      Server: {
        EncodeUri: encodeURIComponent,
        RequestAsync: async (...args) => {
          calls.push(args)
          return { ok: true, json }
        },
      },
    },
  }
  await expect(lastTurn(ctx, "other")).rejects.toThrow("Session")
  expect(await lastTurn(ctx, "one")).toEqual(files)
  expect(calls).toEqual([["GET", "/api/session/one/diff?context=20", undefined, { server: "local" }]])
})
