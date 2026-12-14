import type { PrCheck } from "../rpc/github-types"

/** GitHub Actions jobs a re-run was requested for, as the PR showed them just before. */
export type RerunRequest = { pr: string; jobs: readonly { name: string; runId: number; jobId: number }[] }

const STATUS_ORDER: Record<PrCheck["status"], number> = { fail: 0, cancelled: 1, pending: 2, pass: 3 }

/**
 * The jobs a re-run of `what` starts: one job, the failed and cancelled jobs of `runs`, or every job in them.
 * Jobs that passed and depend on a failed one also run again; GitHub reports those as new jobs.
 */
export function rerunJobs(items: readonly PrCheck[], what: "failed" | "all" | PrCheck, runs: readonly number[]) {
  const picked =
    typeof what !== "string"
      ? [what]
      : items.filter(
          (check) =>
            check.runId !== undefined &&
            runs.includes(check.runId) &&
            (what === "all" || check.status === "fail" || check.status === "cancelled"),
        )
  return picked.flatMap((check) =>
    check.runId !== undefined && check.jobId !== undefined
      ? [{ name: check.name, runId: check.runId, jobId: check.jobId }]
      : [],
  )
}

// A re-run job gets a new ID in the same workflow run, so a check with the job's name and run but another ID is it.
const reported = (items: readonly PrCheck[], job: RerunRequest["jobs"][number]) =>
  items.some((check) => check.runId === job.runId && check.name === job.name && check.jobId !== job.jobId)

/** Re-run jobs GitHub doesn't report yet. Right after a re-run it may drop the old jobs before listing the new ones. */
export function unreportedJobs(items: readonly PrCheck[], requests: readonly RerunRequest[]) {
  const jobs = new Map(requests.flatMap((request) => request.jobs.map((job) => [job.jobId, job] as const)))
  return [...jobs.values()].filter((job) => !reported(items, job))
}

/** The checks with each re-run job GitHub doesn't report yet shown as pending, in place of its old result. */
export function withRequestedReruns(items: readonly PrCheck[], requests: readonly RerunRequest[]): PrCheck[] {
  const waiting = unreportedJobs(items, requests)
  if (!waiting.length) return [...items]
  const old = new Set(waiting.map((job) => job.jobId))
  return [
    ...items.filter((check) => check.jobId === undefined || !old.has(check.jobId)),
    ...waiting.map((job): PrCheck => ({ name: job.name, status: "pending", runId: job.runId })),
  ].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name))
}
