import { prKey } from "../../pr-queue"
import type { PullRequest } from "../../rpc/github-types"
import type { SprintPullRequests } from "../../rpc/linear-types"
import type { LoadedPr } from "../pr-types"

const isClosed = (pr: LoadedPr) => pr.state === "CLOSED" || pr.state === "MERGED"

/** Shows what the PR panel read in a list. A closed or merged PR leaves it; an unchanged list is returned as it is. */
export function patchRows<T extends PullRequest>(rows: T[], target: LoadedPr, waiting: number): T[] {
  const key = prKey(target)
  if (isClosed(target)) return rows.some((pr) => prKey(pr) === key) ? rows.filter((pr) => prKey(pr) !== key) : rows
  const { review, checks, mergeState, draft, updated, title } = target
  const moreThreads = !!target.missing?.threads || undefined
  const stale = (pr: T) =>
    prKey(pr) === key &&
    (pr.review !== review ||
      pr.checks !== checks ||
      pr.mergeState !== mergeState ||
      pr.draft !== draft ||
      pr.waiting !== waiting ||
      pr.moreThreads !== moreThreads ||
      pr.updated !== updated ||
      pr.title !== title)
  if (!rows.some(stale)) return rows
  return rows.map((pr) =>
    stale(pr) ? { ...pr, review, checks, mergeState, draft, waiting, moreThreads, updated, title } : pr,
  )
}

export const patchTickets = (
  tickets: SprintPullRequests["tickets"],
  patch: (rows: SprintPullRequests["tickets"][number]["prs"]) => SprintPullRequests["tickets"][number]["prs"],
) => tickets.map((ticket) => ({ ...ticket, prs: patch(ticket.prs) }))

/** What the PR panel read while a list was loading. The list may have been answered earlier, so these go on top. */
export function createPanelReads(loading: () => boolean) {
  const reads = new Map<string, { pr: LoadedPr; waiting: number; order: number }>()
  let order = 0
  return {
    /** Returns whether the PR was closed when last read and is open again, so that a load may be missing its row. */
    add(pr: LoadedPr, waiting: number) {
      const before = reads.get(prKey(pr))
      if (!loading()) reads.clear()
      reads.set(prKey(pr), { pr, waiting, order: ++order })
      return !!before && isClosed(before.pr) && !isClosed(pr)
    },
    /** Call it when a load starts: the result puts everything read from then on over the rows that load brings. */
    since() {
      const start = order
      return <T extends PullRequest>(rows: T[]) => {
        for (const read of reads.values()) if (read.order > start) rows = patchRows(rows, read.pr, read.waiting)
        return rows
      }
    },
  }
}
