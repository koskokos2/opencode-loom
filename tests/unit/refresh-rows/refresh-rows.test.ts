import { expect, test } from "bun:test"
import { refreshRows } from "../../support/seams"
import type { SprintPullRequests } from "../../support/seams"

const sprint = (extra: Partial<SprintPullRequests>): SprintPullRequests => ({
  status: "ok",
  cycles: [],
  tickets: [],
  folders: {},
  ...extra,
})

test("a GitHub refresh lists both lists, then the PRs whose statuses are still on their way", () => {
  expect(refreshRows({ prs: { mine: "done", requested: "running", statuses: "running", count: 3 } })).toEqual([
    { text: "prs.step.mine", state: "done" },
    { text: "prs.step.requested", state: "running" },
    { text: "prs.step.statuses", count: 3, state: "running" },
  ])
  expect(refreshRows({ prs: { mine: "running", requested: "running", statuses: "waiting", count: 0 } })).toContainEqual(
    { text: "prs.step.statuses", state: "waiting" },
  )
})

test("a Sprint refresh shows Linear's progress between its list and its statuses", () => {
  expect(
    refreshRows({
      sprintLoad: { list: "done", statuses: "running", count: 2 },
      sprint: sprint({ refreshing: true, progress: { step: "links", done: 3, total: 8 } }),
    }),
  ).toEqual([
    { text: "prs.step.sprint", state: "done" },
    { text: "prs.step.linearLinks", params: { done: 3, total: 8 }, state: "running" },
    { text: "prs.step.statuses", count: 2, state: "running" },
  ])
})

test("between polls only Linear's own step shows", () => {
  expect(refreshRows({ sprint: sprint({ refreshing: true, progress: { step: "tickets" } }) })).toEqual([
    { text: "prs.step.linearTickets", state: "running" },
  ])
  expect(refreshRows({ sprintLoad: { statuses: "waiting", count: 0 }, sprint: sprint({ refreshing: true }) })).toEqual([
    { text: "prs.step.linear", state: "running" },
  ])
})

test("nothing in progress has no rows", () => {
  expect(refreshRows({ sprint: sprint({}) })).toEqual([])
})
