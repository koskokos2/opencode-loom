import type { SprintPullRequests } from "../../rpc/linear-types"

export type LoadStep = "waiting" | "running" | "done" | "failed"
/** A load of Mine and Review requested: each list, then the review decisions and checks of `count` PRs. */
export type PrsLoad = { mine: LoadStep; requested: LoadStep; statuses: LoadStep; count: number }
/**
 * A load of the Sprint list: its tickets and their PRs, then the review decisions and checks of `count` new PRs. A poll
 * for a refresh's progress has no `list` step of its own.
 */
export type SprintLoad = { list?: LoadStep; statuses: LoadStep; count: number }

/** One line of the refresh button's tooltip. With `count`, the line is the plural `prs.step.statusesOf`. */
export type RefreshRow = {
  text:
    | "prs.step.mine"
    | "prs.step.requested"
    | "prs.step.statuses"
    | "prs.step.sprint"
    | "prs.step.linear"
    | "prs.step.linearTickets"
    | "prs.step.linearLinks"
  count?: number
  params?: Record<string, number>
  state: LoadStep
}

const statusRow = (state: LoadStep, count: number): RefreshRow =>
  state === "waiting" || count === 0
    ? { text: "prs.step.statuses", state }
    : { text: "prs.step.statuses", count, state }

/** What a refresh has done and what it's still waiting on, for the lists it covers. */
export function refreshRows(input: {
  prs?: PrsLoad
  sprintLoad?: SprintLoad
  sprint?: SprintPullRequests
}): RefreshRow[] {
  const rows: RefreshRow[] = []
  const { prs, sprintLoad, sprint } = input
  if (prs)
    rows.push(
      { text: "prs.step.mine", state: prs.mine },
      { text: "prs.step.requested", state: prs.requested },
      statusRow(prs.statuses, prs.count),
    )
  if (sprintLoad?.list) rows.push({ text: "prs.step.sprint", state: sprintLoad.list })
  if (sprint?.status === "ok" && sprint.refreshing) {
    const progress = sprint.progress
    if (progress?.step === "links" && progress.total > 0)
      rows.push({
        text: "prs.step.linearLinks",
        params: { done: progress.done, total: progress.total },
        state: "running",
      })
    else rows.push({ text: progress ? "prs.step.linearTickets" : "prs.step.linear", state: "running" })
  }
  if (sprintLoad && sprintLoad.statuses !== "waiting") rows.push(statusRow(sprintLoad.statuses, sprintLoad.count))
  return rows
}
