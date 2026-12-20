import { expect, test } from "bun:test"
import { decision, merge, rerun, canReview, canMerge } from "../../gui/pr-decisions"
import { duration, logLink, pendingRuns, retryable } from "../../gui/pr-checks"
import { mergeTracker, outcome } from "../../gui/pr-merges"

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
      Server: { Connected: signal },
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
  expect(canMerge({ ...pr, draft: true })).toBe(false)
  await expect(merge(rpc, { ...pr, fork: true }, tracker, "merge", true, "")).rejects.toThrow("options")
  await expect(merge(rpc, pr, tracker, "rebase", false, "")).rejects.toThrow("options")
  await merge(rpc, pr, tracker, "squash", false, "Change")
  expect(calls).toEqual([
    ["githubMergePullRequest", { repo: pr.repo, number: 17, method: "squash", sha: pr.headSha, title: "Change" }],
  ])
  await expect(merge(rpc, pr, tracker, "merge", false, "")).rejects.toThrow("already")
  expect(tracker.find(pr).state).toBe("queued")
})
test("list omissions, transport failures and reversed refresh order never confirm the wrong merge", async () => {
  const late = Promise.withResolvers()
  const { tracker, messages } = fixture(() => late.promise)
  await expect(
    merge(
      async () => {
        throw Error("offline")
      },
      pr,
      tracker,
      "squash",
      true,
      "Title",
    ),
  ).rejects.toThrow("response")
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
  await expect(
    merge(
      () => {
        throw Error("unexpected write")
      },
      denied,
      tracker,
      "merge",
      false,
      "",
    ),
  ).rejects.toThrow("options")
  const job = { jobId: 1, runId: 2, status: "fail" }
  const intent = rerun(
    () => {
      throw Error("unexpected write")
    },
    { ...pr, checkItems: [job] },
    true,
  )
  expect(() => intent.write("", { ...denied, checkItems: [job] })).toThrow("checks changed")
  expect(decision(null, pr, true).draft.key).not.toBe(decision(null, { ...pr, headSha: "new" }, true).draft.key)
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
