import { expect, mock, test } from "bun:test"
import { decision, decisions, merge, rerun, canReview, mergeIntent, mergeState } from "../../gui/pr-decisions"
import { duration, logLink, pendingRuns, retryable } from "../../gui/pr-checks"
import { mergeTracker, outcome } from "../../gui/pr-merges"
import { reviewWrites } from "../../gui/pr-write"

mock.module("@opencode/ui", () => {
  const nodes =
    "row col box text rich button iconButton icon field loader frame virtualList image tooltip checkbox markdown"
  return Object.fromEntries(nodes.split(" ").map((type) => [type, (...args) => ({ type, args })]))
})

const pr = {
  repo: "example/demo",
  number: 17,
  branch: "topic",
  base: "main",
  headSha: "a".repeat(40),
  state: "OPEN",
  viewer: "reviewer",
  author: "author",
  merge: { methods: ["merge", "squash"], canMerge: true },
}
function fixture(rpc = async () => ({ status: "ok", pr })) {
  const signal = { Connect() {} }
  const messages = []
  const ctx = {
    services: {
      Toast: { Show: (item) => messages.push(item) },
      System: { Now: () => 1 },
      Server: { Connected: signal, OnEvent: () => signal },
      Servers: { Current: () => "local" },
    },
    Disposing: signal,
  }
  const tracker = mergeTracker(ctx, rpc, () => {})
  return { messages, tracker }
}
test("a merge is tied to its reviewed head and deletion stays opt-in and same-repo only", async () => {
  const { tracker } = fixture()
  const calls = []
  const rpc = async (method, input) => {
    calls.push([method, input])
    return { ok: true, pending: "queued" }
  }
  expect(canReview({ ...pr, viewerIsAuthor: true })).toBe(false)
  await merge(rpc, pr, tracker, "squash", false, "Change")
  expect(calls).toEqual([
    ["githubMergePullRequest", { repo: pr.repo, number: 17, method: "squash", sha: pr.headSha, title: "Change" }],
  ])
  expect(tracker.find(pr).state).toBe("queued")
  await merge(rpc, { ...pr, fork: true }, tracker, "merge", true, "")
  expect(calls[1][1].deleteBranch).toBeUndefined()
})
test("list omissions, transport failures and reversed refresh order never confirm the wrong merge", async () => {
  const late = Promise.withResolvers()
  const { tracker, messages } = fixture(() => late.promise)
  const offline = async () => {
    throw Error("offline")
  }
  expect(await merge(offline, pr, tracker, "squash", true, "Title")).toBeUndefined()
  expect(tracker.find(pr).state).toBe("pending")
  const first = tracker.refresh()
  tracker.observe({ ...pr, merge: { pending: "auto" } })
  late.resolve({ status: "ok", pr: { ...pr, state: "MERGED" } })
  await first
  expect(tracker.find(pr).state).toBe("auto")
  expect(outcome(tracker.find(pr), pr, 120002)).toBe("pending")
  tracker.observe({ ...pr, headSha: "new" })
  expect(tracker.find(pr).state).toBe("failed")
  expect(messages).toHaveLength(2)
  tracker.record(pr, "pending")
  tracker.observe({ ...pr, state: "MERGED" })
  expect(tracker.find(pr).state).toBe("merged")
})
test("closing remotely, changing accounts or losing write access invalidates pending actions", async () => {
  const { tracker } = fixture()
  tracker.record(pr, "queued")
  tracker.observe({ ...pr, state: "CLOSED" })
  expect(tracker.find(pr).state).toBe("failed")
  tracker.observe({ ...pr, viewer: "another" })
  expect(tracker.find(pr)).toBeUndefined()
  const denied = { ...pr, merge: { ...pr.merge, canMerge: false } }
  const job = { jobId: 1, runId: 2, status: "fail" }
  const intent = rerun(
    () => {
      throw Error("unexpected write")
    },
    { ...pr, checkItems: [job] },
    true,
  )
  expect(() => intent.write("", { ...denied, checkItems: [job] })).toThrow("checks changed")
})
test("a drafted change request is still there after a push", () => {
  expect(decision(null, { ...pr, headSha: "new" }, true).draft.key).toBe(decision(null, pr, true).draft.key)
})
test("checks show safe log links, format durations and wait for the whole workflow to finish", () => {
  expect([0, 59, 60, 73].map(duration)).toEqual(["0s", "59s", "1m", "1m 13s"])
  expect(logLink("https://ci.example.org/jobs/12?test=1")).toBe(true)
  for (const url of [
    undefined,
    "file:///a",
    "http://example.org",
    "https://example.org\\bad",
    "https://user@example.org/",
    "https://example.org/\0",
  ])
    expect(logLink(url)).toBe(false)
  const job = { jobId: 1, runId: 2, status: "fail" }
  const current = { ...pr, checkItems: [job, { jobId: 3, runId: 2, status: "pending" }] }
  expect(retryable(job, pendingRuns(current))).toBe(false)
  expect(retryable({ ...job, status: "pass" }, new Set())).toBe(false)
  expect(retryable({ ...job, status: "cancelled" }, new Set())).toBe(true)
  expect(() => rerun(null, current, false, 1).write("", current)).toThrow("changed")
  expect(() => rerun(null, current, true).write("", current)).toThrow("changed")
})
test("approvals and change requests pin the revision and reruns use only eligible workflow IDs", async () => {
  const calls = []
  const rpc = async (method, input) => {
    calls.push([method, input])
    return { ok: true }
  }
  await decision(rpc, pr, true).write("Please fix", pr)
  expect(calls[0]).toEqual(["githubRequestChanges", { repo: pr.repo, number: 17, sha: pr.headSha, body: "Please fix" }])
  expect(() => decision(rpc, pr, false).write("", { ...pr, viewerReview: "APPROVED" })).toThrow()
  const current = {
    ...pr,
    checkItems: [
      { jobId: 1, runId: 3, status: "fail" },
      { jobId: 2, runId: 3, status: "fail" },
      { jobId: 4, runId: 5, status: "pass" },
    ],
  }
  await rerun(rpc, current, true).write("", current)
  expect(calls[1][1].runs).toEqual([3])
  expect(() => rerun(rpc, current, false, 1).write("", { ...pr, checkItems: [] })).toThrow("changed")
})
test("Merge is offered by what GitHub reports, and an unconfirmed or failed one can be tried again", () => {
  const { tracker } = fixture()
  const ready = { ...pr, mergeable: "MERGEABLE", mergeState: "CLEAN" }
  const reason = (changes) => mergeState({ ...ready, ...changes }, tracker)
  for (const state of ["CLEAN", "UNSTABLE", "HAS_HOOKS"]) expect(reason({ mergeState: state })).toEqual({})
  for (const state of ["BEHIND", "BLOCKED", "DIRTY", "UNKNOWN"])
    expect(reason({ mergeState: state }).reason).toBeTruthy()
  expect(reason({ mergeable: "UNKNOWN" }).reason).toBeTruthy()
  for (const hidden of [{ draft: true }, { state: "CLOSED" }, { merge: { ...pr.merge, canMerge: false } }])
    expect(reason(hidden)).toBeUndefined()
  for (const state of ["pending", "failed"]) {
    tracker.record(ready, state)
    expect(reason()).toEqual({})
  }
  for (const state of ["queued", "auto", "merged"]) {
    tracker.record(ready, state)
    expect(reason().reason).toContain("#17")
    expect(reason({ headSha: "b".repeat(40) })).toEqual({})
  }
})
test("a lost merge stays unconfirmed until GitHub reports it, and a failed one can still turn out merged", () => {
  const { tracker } = fixture()
  tracker.record(pr, "pending")
  expect(outcome(tracker.find(pr), pr, 200000)).toBe("pending")
  tracker.record(pr, "failed")
  tracker.observe({ ...pr, state: "MERGED" })
  expect(tracker.find(pr).state).toBe("merged")
  tracker.observe({ ...pr, headSha: "new" })
  expect(tracker.find(pr)).toBeUndefined()
})
test("a queued or auto merge that carries on after a push ends as merged, not failed", () => {
  const { tracker, messages } = fixture()
  const pushed = { ...pr, headSha: "b".repeat(40) }
  tracker.record(pr, "auto")
  tracker.observe({ ...pushed, merge: { pending: "auto" } })
  expect(tracker.find(pr).state).toBe("auto")
  tracker.observe({ ...pushed, state: "MERGED" })
  expect(tracker.find(pr).state).toBe("merged")
  tracker.record(pr, "queued")
  tracker.observe({ ...pushed, state: "MERGED" })
  expect(messages.map((m) => m.title)).toEqual(["Merged #17", "Merged #17"])
  tracker.record(pr, "queued")
  tracker.observe(pushed)
  expect(tracker.find(pr).state).toBe("failed")
})
test("a merge is refused once the PR has another base, is closed, or gh uses another account", async () => {
  const { tracker } = fixture()
  const ctx = { services: { Toast: { Show() {} } } }
  const saved = { choices: ["squash"], method: "squash" }
  const title = { SetText() {}, Text: () => "Title" }
  const calls = []
  let latest
  const rpc = async (method) => {
    if (method === "githubPullRequestSummary") return latest
    calls.push(method)
    return { ok: true, output: "" }
  }
  const confirm = () =>
    reviewWrites(rpc).submit(
      pr,
      mergeIntent(ctx, rpc, tracker, pr, title, saved, () => {}),
      "",
    )
  for (const change of [{ base: "release" }, { state: "CLOSED" }, { viewer: "other" }, { headSha: "new" }]) {
    latest = { pr: { ...pr, ...change } }
    await expect(confirm()).rejects.toThrow("changed")
  }
  latest = {}
  await expect(confirm()).rejects.toThrow("Could not verify")
  expect(calls).toEqual([])
  latest = { pr: { ...pr, baseSha: "new" } }
  await confirm()
  expect(calls).toEqual(["githubMergePullRequest"])
})
test("confirming sends the commit on screen, and GitHub decides", async () => {
  const { tracker, messages } = fixture()
  const calls = []
  const results = [
    { ok: false, output: "Head branch was modified." },
    { ok: true, output: "" },
  ]
  const rpc = async (method, input) => {
    if (method === "githubPullRequestSummary") return { pr }
    calls.push([method, input.sha])
    return results.shift()
  }
  const remembered = []
  const ctx = { services: { Toast: { Show: (item) => messages.push(item) } } }
  const title = { SetText() {}, Text: () => "Title" }
  const saved = { choices: ["squash"], method: "squash" }
  const intent = mergeIntent(ctx, rpc, tracker, pr, title, saved, (m) => remembered.push(m))
  const { submit } = reviewWrites(rpc)
  const confirm = () => submit(pr, intent, "")
  await expect(confirm()).rejects.toThrow("modified")
  expect(tracker.find(pr).state).toBe("failed")
  expect(remembered).toEqual([])
  await confirm()
  expect(calls).toEqual(Array(2).fill(["githubMergePullRequest", pr.headSha]))
  expect(remembered).toEqual(["squash"])
  expect(messages.map((m) => m.title)).toEqual(["Merged #17"])
})
test("updating a branch merges the base unless you picked a rebase, whatever the repository merges with", () => {
  const signal = { Connect() {}, Fire() {} }
  const value = { list: [] }
  const ctx = {
    CreateEditor() {},
    CreateSignal: () => signal,
    services: { Store: { Value: () => ({ Get: () => value, Set() {}, Version: () => 0, Changed: signal }) } },
  }
  const { remembered } = decisions(ctx)
  const rebasing = { ...pr, merge: { ...pr.merge, methods: ["merge", "rebase"], defaultMethod: "rebase" } }
  expect(remembered(rebasing, false).method).toBe("rebase")
  expect(remembered(rebasing, true).method).toBe("merge")
})

test("a queued merge keeps the title, method and branch choice it was confirmed with", async () => {
  const { tracker } = fixture()
  const calls = []
  const ahead = Promise.withResolvers()
  const rpc = async (method, input) => {
    if (method === "githubPullRequestSummary") return { pr }
    calls.push(input)
    return { ok: true, output: "" }
  }
  let text = ""
  const title = { SetText: (value) => (text = value), Text: () => text }
  const ctx = { services: { Toast: { Show() {} } } }
  const saved = { choices: ["merge", "squash"], method: "merge" }
  const { submit } = reviewWrites(rpc)
  const before = submit(pr, { quickCheck: true, write: () => ahead.promise }, "")
  const first = mergeIntent(ctx, rpc, tracker, pr, title, saved, () => {})
  first.opened()
  title.SetText("Typed title")
  const merging = submit(pr, first, "")
  const box = first.options(() => {}).find((node) => node.args[0].key === "loom-delete-branch")
  box.args[0].onChange()
  // Building another merge, as pressing Merge again does, leaves the field alone. Opening one fills it.
  mergeIntent(ctx, rpc, tracker, pr, title, saved, () => {})
  expect(title.Text()).toBe("Typed title")
  const other = { ...pr, number: 18, title: "Other" }
  mergeIntent(ctx, rpc, tracker, other, title, saved, () => {}).opened()
  expect(title.Text()).toBe("Other (#18)")
  ahead.resolve({ ok: true, output: "" })
  await Promise.all([before, merging])
  expect(calls).toEqual([{ repo: pr.repo, number: 17, sha: pr.headSha, method: "merge", title: "Typed title" }])
})

test("a partly started re-run marks only the runs GitHub accepted as pending", async () => {
  const marked = []
  const current = {
    ...pr,
    checkItems: [
      { name: "unit", jobId: 1, runId: 3, status: "fail" },
      { name: "lint", jobId: 2, runId: 5, status: "fail" },
    ],
  }
  const partly = { ok: true, output: "Re-run started for 1 of 2 workflow runs.", refused: [3] }
  const intent = rerun(
    async () => partly,
    current,
    true,
    undefined,
    (_, jobs) => marked.push(...jobs),
  )
  expect(await intent.write("", current)).toBe(partly)
  expect(marked).toEqual([{ name: "lint", runId: 5, jobId: 2 }])
})
