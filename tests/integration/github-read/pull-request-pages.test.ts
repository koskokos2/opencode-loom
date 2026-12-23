import { afterEach, expect, test } from "bun:test"
import { fakeGh, ghCalls, graphqlQuery, resetGh, type GhRule } from "../../support/fake-gh"
import { pullRequestDetails } from "../../support/seams"
import { checkRun, detailsPr, detailsReply, detailsThread, Q, threadComment } from "./helpers"

afterEach(() => resetGh())

const SHA = "a".repeat(40)
const connection = <T>(nodes: T[], totalCount: number, endCursor?: string) => ({
  totalCount,
  pageInfo: { hasNextPage: !!endCursor, endCursor: endCursor ?? null },
  nodes,
})
const checks = (from: number, count: number) => Array.from({ length: count }, (_, i) => checkRun(`check ${from + i}`))
const thread = (id: number) => {
  const comment = threadComment(`C${id}`, id, "2026-02-02T09:00:00Z")
  return detailsThread(`T${id}`, comment, [comment])
}
const commits = (contexts: unknown, state = "FAILURE") => ({
  nodes: [{ commit: { statusCheckRollup: { state, contexts } } }],
})
const nextPage = (cursor: string, node: Record<string, unknown>): GhRule => ({
  args: ["/^query=query\\(\\$id: ID!, \\$checks/", cursor],
  json: { data: { node: { headRefOid: SHA, ...node } } },
})
const load = async (overrides: Record<string, unknown>, pages: GhRule[] = []) => {
  fakeGh([
    { args: [Q.behind], code: 1 },
    { args: [Q.codeOwners], code: 1 },
    ...pages,
    { args: [Q.details], json: detailsReply(detailsPr(7, overrides)) },
  ])
  const result = await pullRequestDetails("acme/web", 7)
  const requests = ghCalls().filter((call) => graphqlQuery(call)?.includes("$checksAfter")).length
  return { pr: result.pr!, requests }
}

test("a PR with one page of checks and threads needs no further request", async () => {
  const { pr, requests } = await load({
    commits: commits(connection(checks(0, 3), 3), "SUCCESS"),
    reviewThreads: connection([thread(1)], 1),
  })
  expect(requests).toBe(0)
  expect(pr.checkItems).toHaveLength(3)
  expect(pr.missing).toBeUndefined()
})

test("reads every page of checks and threads, together where both have more", async () => {
  const failure = checkRun("late failure", { conclusion: "FAILURE" })
  const { pr, requests } = await load(
    {
      commits: commits(connection(checks(0, 100), 201, "c1")),
      reviewThreads: connection([thread(1)], 2, "t1"),
    },
    [
      nextPage("checksAfter=c1", {
        commits: commits(connection(checks(100, 100), 201, "c2")),
        reviewThreads: connection([thread(2)], 2),
      }),
      nextPage("checksAfter=c2", { commits: commits(connection([failure], 201)) }),
    ],
  )
  expect(requests).toBe(2)
  expect(pr.checkItems).toHaveLength(201)
  expect(pr.checkItems.filter((check) => check.status === "fail").map((check) => check.name)).toEqual(["late failure"])
  expect(pr.threads.map((item) => item.id)).toEqual(["T1", "T2"])
  expect(pr.missing).toBeUndefined()
})

test("stops after five pages and counts what it left out", async () => {
  const { pr, requests } = await load({ commits: commits(connection(checks(0, 100), 620, "c1")) }, [
    nextPage("checksAfter=c1", { commits: commits(connection(checks(100, 100), 620, "c1")) }),
  ])
  expect(requests).toBe(4)
  expect(pr.checkItems).toHaveLength(500)
  expect(pr.missing).toEqual({ checks: 120 })
})

test("keeps what it has when a page can't be read or belongs to another commit", async () => {
  const overrides = {
    commits: commits(connection(checks(0, 100), 150, "c1")),
    reviewThreads: connection([thread(1)], 4, "t1"),
  }
  const failed: GhRule = { args: ["checksAfter=c1"], code: 1, stderr: "gh: HTTP 502" }
  const pushed = nextPage("checksAfter=c1", {
    headRefOid: "b".repeat(40),
    commits: commits(connection(checks(100, 50), 50)),
    reviewThreads: connection([thread(2)], 4),
  })
  for (const page of [failed, pushed]) {
    const { pr, requests } = await load(overrides, [page])
    expect(requests).toBe(1)
    expect(pr.checkItems).toHaveLength(100)
    expect(pr.missing).toEqual({ checks: 50, threads: 3 })
  }
})
