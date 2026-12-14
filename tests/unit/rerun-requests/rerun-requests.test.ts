import { expect, test } from "bun:test"
import { rerunJobs, unreportedJobs, withRequestedReruns } from "../../support/seams"
import type { PrCheck, RerunRequest } from "../../support/seams"

const lint: PrCheck = { name: "lint", status: "pass", runId: 1, jobId: 10 }
const unit: PrCheck = { name: "unit", status: "fail", runId: 1, jobId: 11 }
const e2e: PrCheck = { name: "e2e", status: "cancelled", runId: 2, jobId: 20 }
const external: PrCheck = { name: "deploy preview", status: "pass" }
const before = [unit, e2e, external, lint]

test("re-running failed jobs picks the failed and cancelled jobs of the chosen runs", () => {
  expect(rerunJobs(before, "failed", [1])).toEqual([{ name: "unit", runId: 1, jobId: 11 }])
  expect(rerunJobs(before, "all", [1, 2]).map((job) => job.jobId)).toEqual([11, 20, 10])
  expect(rerunJobs(before, e2e, [])).toEqual([{ name: "e2e", runId: 2, jobId: 20 }])
  expect(rerunJobs(before, external, [])).toEqual([])
})

test("a re-run job GitHub doesn't list yet shows as pending instead of disappearing", () => {
  const request: RerunRequest = { pr: "org/app#1", jobs: rerunJobs(before, "failed", [1]) }
  const afterRerun = [external, lint]
  expect(unreportedJobs(afterRerun, [request])).toHaveLength(1)
  expect(withRequestedReruns(afterRerun, [request])).toEqual([
    { name: "unit", status: "pending", runId: 1 },
    external,
    lint,
  ])
})

test("a re-run job still showing its old result shows as pending", () => {
  const request: RerunRequest = { pr: "org/app#1", jobs: rerunJobs(before, "failed", [1]) }
  expect(withRequestedReruns(before, [request]).find((check) => check.name === "unit")).toEqual({
    name: "unit",
    status: "pending",
    runId: 1,
  })
})

test("once GitHub lists the new job, its own result shows", () => {
  const request: RerunRequest = { pr: "org/app#1", jobs: rerunJobs(before, "failed", [1]) }
  const listed = [{ ...unit, status: "pass" as const, jobId: 12 }, external, lint]
  expect(unreportedJobs(listed, [request])).toEqual([])
  expect(withRequestedReruns(listed, [request])).toEqual(listed)
})

test("a job requested twice shows once", () => {
  const request: RerunRequest = { pr: "org/app#1", jobs: rerunJobs(before, unit, []) }
  expect(withRequestedReruns([lint], [request, request]).filter((check) => check.name === "unit")).toHaveLength(1)
})
