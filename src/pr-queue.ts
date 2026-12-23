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

export function readiness(pr: BranchPullRequest, unread = false) {
  if (pr.state !== "open") return undefined
  if (pr.review === "CHANGES_REQUESTED" || pr.checks === "FAILURE" || pr.checks === "ERROR") return "attention"
  if (pr.mergeState === "DIRTY") return "attention"
  if ((pr.waiting ?? 0) > 0 || (!pr.byOthers && unread)) return "unresolved"
  if (pr.checks === "PENDING" || pr.checks === "EXPECTED") return "running"
  const reviewed = pr.review !== "REVIEW_REQUIRED"
  if (pr.mergeState === "BEHIND" || (pr.mergeState === "BLOCKED" && reviewed)) return "waiting"
  if (pr.moreThreads) return undefined
  if ((pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS") && reviewed) return "ready"
  return undefined
}

// Where noticeVersion keeps these parts.
const HEAD = 0
const MERGE = 4
const COMMENTED = 5
const UPDATED = 6
const REQUESTED = 7

/** Whether the review and checks have loaded; the lists show their PRs before that. */
const detailsLoaded = (pr: BranchPullRequest) => !!(pr.headSha || pr.review || pr.checks) || pr.mergeState !== undefined

/**
 * What a PR looked like when it was snoozed until its next update. The lists, their checks and the sidebar's own copy
 * of a PR load separately, so a part that hasn't loaded is null. `requested` is undefined until review requests load.
 */
export function noticeVersion(
  pr: BranchPullRequest,
  updated: number,
  requested: boolean | undefined,
  loaded = detailsLoaded(pr),
) {
  const none = loaded ? "NONE" : null
  return JSON.stringify([
    pr.headSha || null,
    pr.checks || none,
    pr.review || none,
    pr.waiting ?? null,
    // GitHub works this out again after every push to the base branch.
    pr.mergeState === "UNKNOWN" ? null : pr.mergeState || null,
    // Only the sidebar's own copy, the one with a commit, knows about comments.
    pr.othersCommentedAt || (pr.headSha ? 0 : null),
    updated || null,
    requested ?? null,
  ])
}

function versionParts(version: string): unknown[] | undefined {
  try {
    const parts: unknown = JSON.parse(version)
    return Array.isArray(parts) ? parts : undefined
  } catch {
    return undefined
  }
}

const known = (value: unknown) => value !== null && value !== undefined && value !== ""
const isOlder = (before: unknown, after: unknown) =>
  typeof before === "number" && typeof after === "number" && after < before

/** Whether a PR known only from the lists was read before the snooze, as in a window that hasn't refreshed since. */
function readBefore(before: unknown[], after: unknown[]) {
  return isOlder(before[UPDATED], after[UPDATED]) && !known(after[HEAD])
}

/**
 * The version a snooze goes on with, which takes in the parts that weren't loaded when it was saved, or undefined once
 * the PR has changed.
 */
export function continueSnooze(saved: string, now: string) {
  if (saved === now) return saved
  const before = versionParts(saved)
  const after = versionParts(now)
  if (!before || before.length !== after?.length) return undefined
  if (readBefore(before, after)) return saved
  // Snoozes used to save "no comments" as not loaded.
  if (known(before[HEAD]) && !known(before[COMMENTED])) before[COMMENTED] = 0
  const oldList = isOlder(before[UPDATED], after[UPDATED])
  const next: unknown[] = []
  for (const [i, part] of before.entries()) {
    const current = after[i]
    if (!known(part)) next.push(current)
    else if (
      !known(current) ||
      part === current ||
      // Neither time goes back, except when a comment is deleted.
      ((i === COMMENTED || i === UPDATED) && isOlder(part, current)) ||
      // A merge into the base branch puts the PR behind without anyone touching it.
      (i === MERGE && current === "BEHIND" && part !== "DIRTY") ||
      (i === REQUESTED && oldList)
    )
      next.push(part)
    else return undefined
  }
  return JSON.stringify(next)
}

export type ChecksState = "running" | "finished" | "none"

/** Undefined until the checks have loaded. */
export function checksState(pr: BranchPullRequest, loaded = detailsLoaded(pr)): ChecksState | undefined {
  if (!pr.checks) return loaded ? "none" : undefined
  return pr.checks === "PENDING" || pr.checks === "EXPECTED" ? "running" : "finished"
}

// A new commit has no checks until GitHub starts them.
export const CHECKS_START_MS = 2 * 60_000

/** Decides when "Until checks finish" is over. A commit that starts no checks ends it too, once it has had the time. */
export function checksWait() {
  const quiet = new Map<string, number>()
  return {
    over(key: string, saved: string, now: string, checks: ChecksState | undefined, time: number) {
      const before = versionParts(saved)
      const after = versionParts(now)
      if (!checks || (before && after && readBefore(before, after))) return false
      if (checks !== "none") {
        quiet.delete(key)
        return checks === "finished"
      }
      const since = quiet.get(key) ?? time
      quiet.set(key, since)
      return time - since >= CHECKS_START_MS
    },
    /** When to look again, as nothing else may change by then. */
    next: (time: number) =>
      Math.min(Infinity, ...[...quiet.values()].map((since) => since + CHECKS_START_MS).filter((at) => at > time)),
  }
}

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
  moreThreads: pr.moreThreads,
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

/** PRs listed together under one ticket; a PR without a ticket is a cluster of its own. */
export type QueueCluster = { key: string; ticket?: SprintTicket; rows: QueueItem[] }

/**
 * Pulls PRs that share a ticket up to where the first of them is listed, keeping the list's order otherwise. A PR
 * linked to several tickets joins its first one.
 */
export function clusterByTicket(rows: readonly QueueItem[]): QueueCluster[] {
  const clusters: QueueCluster[] = []
  const byTicket = new Map<string, QueueCluster>()
  for (const row of rows) {
    const ticket = row.tickets.at(0)
    if (!ticket) {
      clusters.push({ key: row.key, rows: [row] })
      continue
    }
    let cluster = byTicket.get(ticket.id)
    if (!cluster) {
      cluster = { key: `ticket:${ticket.id}`, ticket, rows: [] }
      byTicket.set(ticket.id, cluster)
      clusters.push(cluster)
    }
    cluster.rows.push(row)
  }
  return clusters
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
