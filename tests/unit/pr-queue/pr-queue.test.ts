import { expect, test } from "bun:test"
import { clusterByTicket, continueSnooze, matchesQueue, noticeVersion, prQueue, readiness } from "../../support/seams"
import type { PullRequests, SprintPullRequest, SprintTicket } from "../../support/seams"

const pr: SprintPullRequest = {
  repo: "org/app",
  number: 42,
  title: "Cache filter choices",
  url: "",
  draft: false,
  branch: "filters",
  base: "main",
  author: "contributor",
  updated: 100,
  review: "",
  checks: "",
  comments: 0,
  unresolved: 0,
  state: "open",
}

const lists = (fields: Partial<PullRequests>): PullRequests => ({
  status: "ok",
  repos: [],
  folders: {},
  prs: [],
  ...fields,
})
const ticket = (id: string, prs: SprintPullRequest[]): SprintTicket => ({
  id,
  title: id,
  url: "",
  status: "In Progress",
  statusType: "started",
  team: id.split("-")[0],
  prs,
})

test("one PR retains its local status, requested review and all linked tickets", () => {
  const local = {
    ...pr,
    state: "open" as const,
    base: "main",
    repo: "Org/App",
    byOthers: true,
    waiting: 2,
    checks: "FAILURE",
  }
  const tickets = ["WEB-1", "API-2"].map((id) => ticket(id, [pr]))
  const rows = prQueue(lists({ requested: [{ ...pr, updated: 120 }] }), [{ pr: local, directory: "app" }], tickets)
  expect(rows).toHaveLength(1)
  const [row] = rows
  expect(row.sources).toEqual(new Set(["activity", "requested", "sprint"]))
  expect(row.updated).toBe(120)
  expect(row.pr.waiting).toBe(2)
  expect(row.pr.checks).toBe("FAILURE")
  for (const term of ["web-1", "API-2", "@contributor", "#42", "filters"]) expect(matchesQueue(row, term)).toBe(true)
})

test("repo and number identify a PR, and closed and merged links stay out of the queue", () => {
  const rows = prQueue(
    lists({ prs: [{ ...pr, draft: true }] }),
    [],
    [
      ticket("WEB-3", [
        { ...pr, repo: "org/api", updated: 200 },
        { ...pr, number: 23, state: "merged" },
        { ...pr, number: 24, state: "closed" },
      ]),
    ],
  )
  expect(rows.map((row) => [row.key, row.pr.state])).toEqual([
    ["org/api#42", "open"],
    ["org/app#42", "draft"],
  ])
  expect(rows[0].pr.byOthers).toBe(true)
  expect(rows[1].pr.byOthers).toBe(false)
})

test("PRs sharing a ticket are listed together where the first of them appears", () => {
  const at = (number: number, updated: number) => ({ ...pr, number, updated })
  const rows = prQueue(
    lists({ prs: [at(1, 500), at(2, 400)] }),
    [],
    [ticket("WEB-1", [at(3, 300), at(4, 100)]), ticket("WEB-2", [at(5, 200)]), ticket("WEB-9", [at(4, 100)])],
  )
  const clusters = clusterByTicket(rows)
  expect(clusters.map((cluster) => [cluster.ticket?.id, cluster.rows.map((row) => row.pr.number)])).toEqual([
    [undefined, [1]],
    [undefined, [2]],
    ["WEB-1", [3, 4]],
    ["WEB-2", [5]],
  ])
})

test("a mergeable PR is ready unless some of its review threads weren't counted", () => {
  const clean = { ...pr, review: "APPROVED", mergeState: "CLEAN" }
  const marks = (changes: Partial<SprintPullRequest>) => {
    const requested = { ...clean, ...changes, number: 1 }
    const linked = { ...clean, ...changes, number: 2 }
    return prQueue(lists({ requested: [requested] }), [], [ticket("WEB-1", [linked])]).map((row) => readiness(row.pr))
  }
  expect(marks({})).toEqual(["ready", "ready"])
  expect(marks({ moreThreads: true })).toEqual([undefined, undefined])
  expect(marks({ moreThreads: true, waiting: 1 })).toEqual(["unresolved", "unresolved"])
  expect(marks({ moreThreads: true, checks: "FAILURE" })).toEqual(["attention", "attention"])
})

test("a snooze outlasts parts that haven't loaded and ends with a real change", () => {
  const listed = { ...pr, base: "main", state: "open" as const }
  const local = { ...listed, headSha: "a", checks: "FAILURE", review: "REVIEW_REQUIRED" }
  const full = noticeVersion(local, 100, true)
  expect(continueSnooze(full, noticeVersion(listed, 0, undefined))).toBe(full)
  expect(continueSnooze(noticeVersion(local, 0, undefined), full)).toBe(full)
  expect(continueSnooze(full, noticeVersion({ ...local, mergeState: "UNKNOWN" }, 100, true))).toBe(full)
  for (const change of [{ headSha: "b" }, { checks: "SUCCESS" }, { checks: "" }, { review: "APPROVED" }])
    expect(continueSnooze(full, noticeVersion({ ...local, ...change }, 100, true))).toBeUndefined()
  expect(continueSnooze(full, noticeVersion(local, 101, true))).toBeUndefined()
  expect(continueSnooze(full, noticeVersion(local, 100, false))).toBeUndefined()
  // No checks yet is known once the PR's latest commit is.
  const none = noticeVersion({ ...local, checks: "" }, 100, true)
  expect(continueSnooze(none, full)).toBeUndefined()
  // Saved before unknown parts were null.
  const old = JSON.stringify(["a", "FAILURE", "REVIEW_REQUIRED", undefined, undefined, undefined, 100, true])
  expect(continueSnooze(old, full)).toBe(full)
  for (const other of ["a:failed:1", "", "{}"]) expect(continueSnooze(other, full)).toBeUndefined()
})
