import type { Accessor } from "solid-js"
import { createMemo } from "solid-js"
import type { PrCheck } from "../../rpc/github-types"
import type { Details } from "../types"

export type ChecksDeps = {
  closedOrMerged: () => boolean
  pr: () => Details | undefined
  showPassedChecks: Accessor<boolean>
}

export function createChecks(deps: ChecksDeps) {
  const { closedOrMerged, pr, showPassedChecks } = deps

  const failingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "fail"))
  const cancelledChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "cancelled"))
  const pendingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "pending"))
  const passingChecks = createMemo(() => (pr()?.checkItems ?? []).filter((check) => check.status === "pass"))
  const unsuccessfulCount = () => failingChecks().length + cancelledChecks().length
  const hasNonPassingChecks = () => unsuccessfulCount() > 0 || pendingChecks().length > 0
  const visibleChecks = createMemo(() => {
    const items = pr()?.checkItems ?? []
    if (!hasNonPassingChecks() || showPassedChecks()) return items
    return items.filter((check) => check.status !== "pass")
  })
  // GitHub Actions workflow runs behind the checks. GitHub only re-runs a workflow run once all its jobs finished.
  const workflowRuns = createMemo(() => {
    const runs = new Map<number, { running: boolean; unsuccessful: boolean }>()
    for (const check of pr()?.checkItems ?? []) {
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
    failingChecks,
    hasNonPassingChecks,
    passingChecks,
    rerunnableRuns,
    unsuccessfulCount,
    visibleChecks,
  }
}
