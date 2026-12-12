import { expect, test } from "bun:test"
import { matchesQueue, prQueue } from "../src/pr-queue.ts"

const pr = {
  repo: "org/app",
  number: 42,
  title: "Cache filter choices",
  branch: "filters",
  author: "contributor",
  updated: 100,
  state: "open",
}

test("one PR retains its local status, requested review and all linked tickets", () => {
  const local = { ...pr, repo: "Org/App", byOthers: true, waiting: 2, checks: "FAILURE" }
  const tickets = ["WEB-1", "API-2"].map((id) => ({ id, prs: [pr] }))
  const rows = prQueue({ prs: [], requested: [{ ...pr, updated: 120 }] }, [{ pr: local, directory: "app" }], tickets)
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
    { prs: [{ ...pr, draft: true }] },
    [],
    [
      {
        prs: [
          { ...pr, repo: "org/api", updated: 200 },
          { ...pr, number: 23, state: "merged" },
          { ...pr, number: 24, state: "closed" },
        ],
      },
    ],
  )
  expect(rows.map((row) => [row.key, row.pr.state])).toEqual([
    ["org/api#42", "open"],
    ["org/app#42", "draft"],
  ])
  expect(rows[0].pr.byOthers).toBe(true)
  expect(rows[1].pr.byOthers).toBe(false)
})
