import type { SprintTicket } from "./rpc/linear-types"
import type { BranchPullRequest, PullRequest, PullRequests } from "./rpc/github-types"

export type PrSource = "mine" | "requested" | "activity" | "sprint"
export type QueueItem = {
  key: string
  pr: BranchPullRequest
  sources: Set<PrSource>
  updated: number
  author?: string
  directory?: string
  tickets: SprintTicket[]
}

export const prKey = (pr: { repo: string; number: number }) => `${pr.repo.toLowerCase()}#${pr.number}`

export const asBranchPr = (pr: PullRequest): BranchPullRequest => ({
  repo: pr.repo,
  branch: pr.branch,
  base: pr.base ?? "",
  number: pr.number,
  title: pr.title,
  url: pr.url,
  state: pr.draft ? "draft" : "open",
  review: pr.review,
  checks: pr.checks,
  mergeState: pr.mergeState,
  waiting: pr.waiting,
})

export function prQueue(
  lists: PullRequests | undefined,
  activity: readonly { directory: string; pr: BranchPullRequest }[],
  tickets: readonly SprintTicket[],
) {
  const rows = new Map<string, QueueItem>()
  const add = (pr: BranchPullRequest, source: PrSource) => {
    const key = prKey(pr)
    let row = rows.get(key)
    if (!row) {
      row = { key, pr, sources: new Set(), updated: 0, tickets: [] }
      rows.set(key, row)
    }
    row.sources.add(source)
    return row
  }
  // The sidebar knows about local blockers and unread conversations that the list searches don't return.
  for (const { directory, pr } of activity) {
    if (pr.state !== "merged") add(pr, "activity").directory ??= directory
  }
  const listed = (pr: PullRequest, source: PrSource) => {
    const row = add({ ...asBranchPr(pr), byOthers: source !== "mine" }, source)
    row.author ??= pr.author
    row.updated = Math.max(row.updated, pr.updated)
    return row
  }
  for (const pr of lists?.prs ?? []) listed(pr, "mine")
  for (const pr of lists?.requested ?? []) listed(pr, "requested")
  for (const ticket of tickets) {
    for (const pr of ticket.prs) {
      if (pr.state === "open") listed(pr, "sprint").tickets.push(ticket)
    }
  }
  return [...rows.values()].sort((a, b) => b.updated - a.updated)
}

export function matchesQueue(row: QueueItem, query: string) {
  const { pr, author, tickets } = row
  return (
    !query ||
    [
      pr.repo,
      `#${pr.number}`,
      pr.title,
      pr.branch,
      author && `@${author}`,
      ...tickets.flatMap((ticket) => [ticket.id, ticket.title, ticket.status, ticket.assignee]),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  )
}
