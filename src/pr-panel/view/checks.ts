import type { Accessor } from "solid-js"
import { createMemo, createSignal, onCleanup } from "solid-js"
import type { PrCheck } from "../../rpc/github-types"
import { type RerunRequest, rerunJobs, unreportedJobs, withRequestedReruns } from "../rerun-requests"
import type { Details } from "../types"

export type ChecksDeps = {
  closedOrMerged: () => boolean
  load: () => Promise<void>
  pr: () => Details | undefined
  showPassedChecks: Accessor<boolean>
}

// Pauses between reads of the PR while GitHub hasn't listed re-run jobs yet; the regular poll takes over after.
const RERUN_FOLLOW_UP_MS = [2_000, 3_000, 5_000, 8_000, 12_000]

export function createChecks(deps: ChecksDeps) {
  const { closedOrMerged, load, pr, showPassedChecks } = deps

  const prKey = () => {
    const data = pr()
    return data ? `${data.repo}#${data.number}`.toLowerCase() : ""
  }
  const [rerunRequests, setRerunRequests] = createSignal<readonly RerunRequest[]>([])
  const checkItems = createMemo(() =>
    withRequestedReruns(
      pr()?.checkItems ?? [],
      rerunRequests().filter((request) => request.pr === prKey()),
    ),
  )
  let disposed = false
  onCleanup(() => (disposed = true))
  /**
   * Notes the jobs a re-run is about to start, before asking GitHub. The returned function reads the PR once the
   * re-run was requested and, without being awaited, reads it again a few times until GitHub lists the new jobs.
   * Until then those jobs show as pending.
   */
  const watchRerun = (what: "failed" | "all" | PrCheck, runs: readonly number[]) => {
    const request: RerunRequest = { pr: prKey(), jobs: rerunJobs(pr()?.checkItems ?? [], what, runs) }
    const waiting = () =>
      !disposed && prKey() === request.pr && unreportedJobs(pr()?.checkItems ?? [], [request]).length > 0
    const follow = async () => {
      try {
        for (const delay of RERUN_FOLLOW_UP_MS) {
          if (!waiting()) return
          await new Promise((resolve) => setTimeout(resolve, delay))
          if (!waiting()) return
          await load()
        }
      } finally {
        setRerunRequests((list) => list.filter((item) => item !== request))
      }
    }
    return async () => {
      if (request.jobs.length) setRerunRequests((list) => [...list, request])
      await load()
      if (request.jobs.length) void follow()
    }
  }

  const failingChecks = createMemo(() => checkItems().filter((check) => check.status === "fail"))
  const cancelledChecks = createMemo(() => checkItems().filter((check) => check.status === "cancelled"))
  const pendingChecks = createMemo(() => checkItems().filter((check) => check.status === "pending"))
  const passingChecks = createMemo(() => checkItems().filter((check) => check.status === "pass"))
  const unsuccessfulCount = () => failingChecks().length + cancelledChecks().length
  const hasNonPassingChecks = () => unsuccessfulCount() > 0 || pendingChecks().length > 0
  const visibleChecks = createMemo(() => {
    const items = checkItems()
    if (!hasNonPassingChecks() || showPassedChecks()) return items
    return items.filter((check) => check.status !== "pass")
  })
  // GitHub Actions workflow runs behind the checks. GitHub only re-runs a workflow run once all its jobs finished.
  const workflowRuns = createMemo(() => {
    const runs = new Map<number, { running: boolean; unsuccessful: boolean }>()
    for (const check of checkItems()) {
      if (check.runId === undefined) continue
      const run = runs.get(check.runId) ?? { running: false, unsuccessful: false }
      if (check.status === "pending") run.running = true
      if (check.status === "fail" || check.status === "cancelled") run.unsuccessful = true
      runs.set(check.runId, run)
    }
    return runs
  })
  const rerunnableRuns = (failedOnly: boolean) =>
    [...workflowRuns()].filter(([, run]) => !run.running && (!failedOnly || run.unsuccessful)).map(([id]) => id)
  // Re-running needs write access to the repo, which merging needs too.
  const canRerun = () => !!pr()?.merge?.canMerge && !closedOrMerged()
  const canRerunJob = (check: PrCheck) =>
    canRerun() &&
    check.jobId !== undefined &&
    (check.status === "fail" || check.status === "cancelled") &&
    !(check.runId !== undefined && workflowRuns().get(check.runId)?.running)
  return {
    cancelledChecks,
    canRerun,
    canRerunJob,
    checkItems,
    failingChecks,
    hasNonPassingChecks,
    passingChecks,
    rerunnableRuns,
    unsuccessfulCount,
    visibleChecks,
    watchRerun,
  }
}
