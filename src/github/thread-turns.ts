import { Schema } from "effect"
import { decodeJson } from "../decode"
import { dropOldest } from "../lru"
import { waitingForViewer } from "../review-threads"
import type { PullRequest } from "../rpc/github-types"
import { THREAD_LATEST } from "./conversation"
import { run } from "./gh"

const TurnComment = Schema.Struct({
  id: Schema.optional(Schema.String),
  viewerDidAuthor: Schema.optional(Schema.Boolean),
  state: Schema.optional(Schema.String),
})
type TurnComment = typeof TurnComment.Type
const Comments = Schema.optional(Schema.NullOr(Schema.Struct({ nodes: Schema.optional(Schema.Array(TurnComment)) })))
const Thread = Schema.Struct({ isResolved: Schema.optional(Schema.Boolean), head: Comments, comments: Comments })
const TurnsResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Record(
        Schema.String,
        Schema.NullOr(
          Schema.Struct({
            pullRequest: Schema.optional(
              Schema.NullOr(
                Schema.Struct({
                  reviewThreads: Schema.optional(Schema.Struct({ nodes: Schema.optional(Schema.Array(Thread)) })),
                }),
              ),
            ),
          }),
        ),
      ),
    ),
  ),
})
const turnsOf = (nodes: readonly TurnComment[] | undefined) =>
  (nodes ?? []).map((comment) => ({ byViewer: !!comment.viewerDidAuthor, pending: comment.state === "PENDING" }))

// Whose turn each open thread is takes every thread's comments, which costs far more of GitHub's hourly GraphQL budget
// than the rest of the sidebar's query, so it's looked up separately, only for PRs with open threads, and again only
// once the PR changes or the count grows old.
const threadTurns = new Map<string, { stamp: string; at: number; waiting: number }>()
const THREAD_TURNS_MAX_AGE_MS = 5 * 60_000
const THREAD_TURNS_KEPT = 200
export const turnStamp = (viewer: string, updated: number, unresolved: number) => `${viewer}|${updated}|${unresolved}`

type Pr = { repo: string; number: number }
const keyOf = (pr: Pr) => `${pr.repo.toLowerCase()}#${pr.number}`

// How many threads the PR panel last found waiting. It reads past the first 100, which is as far as the lists count.
const panelCounts = new Map<string, { viewer: string; updated: number; waiting: number; partial: boolean }>()

/** Keeps what the PR panel counted, for the lists. `partial` when it couldn't load every thread either. */
export function rememberWaiting(pr: Pr, count: { viewer: string; updated: number; waiting: number; partial: boolean }) {
  panelCounts.delete(keyOf(pr))
  panelCounts.set(keyOf(pr), count)
  while (panelCounts.size > THREAD_TURNS_KEPT) dropOldest(panelCounts)
}

/**
 * Fills in a PR marked `moreThreads` from the PR panel's count. While the PR hasn't changed since the panel counted every
 * thread, that settles it. Otherwise the mark stays and `waiting` is the higher of the two.
 */
export function settleMoreThreads(
  pr: Pr & { waiting?: number; moreThreads?: boolean },
  viewer: string,
  updated: number,
) {
  if (!pr.moreThreads) return
  const known = panelCounts.get(keyOf(pr))
  const panel = known?.viewer === viewer ? known : undefined
  if (panel && !panel.partial && panel.updated >= updated) {
    pr.waiting = panel.waiting
    delete pr.moreThreads
  } else if (panel?.waiting) pr.waiting = Math.max(pr.waiting ?? 0, panel.waiting)
}

/** Sets `waiting` on the `gh` user's own PRs, as the sidebar does. */
export const addOwnWaiting = async (prs: PullRequest[], viewer: string) => {
  for (const pr of prs) if (pr.unresolved === 0) pr.waiting = 0
  await addWaiting(
    prs
      .filter((pr) => pr.unresolved > 0 && !pr.draft)
      .map((pr) => ({ pr, stamp: turnStamp(viewer, pr.updated, pr.unresolved), byOthers: false })),
  )
  for (const pr of prs) settleMoreThreads(pr, viewer, pr.updated)
}

/**
 * Sets `waiting` on each PR with open review threads. `stamp` changes whenever the PR or the `gh` user does. A failed
 * lookup keeps the last count, even from before the PR last changed, and leaves a PR never counted without one.
 */
export async function addWaiting(
  items: readonly { pr: { repo: string; number: number; waiting?: number }; stamp: string; byOthers: boolean }[],
) {
  const now = Date.now()
  const due = new Map<string, (typeof items)[number]>()
  for (const item of items) {
    const known = threadTurns.get(keyOf(item.pr))
    if (!known || known.stamp !== item.stamp || now - known.at >= THREAD_TURNS_MAX_AGE_MS) due.set(keyOf(item.pr), item)
  }
  const counts = await threadsWaiting([...due.values()])
  for (const [key, item] of due) {
    const waiting = counts.get(`${item.pr.repo}#${item.pr.number}`)
    if (waiting === undefined) continue
    threadTurns.delete(key)
    threadTurns.set(key, { stamp: item.stamp, at: now, waiting })
  }
  while (threadTurns.size > THREAD_TURNS_KEPT) dropOldest(threadTurns)
  for (const { pr } of items) {
    const known = threadTurns.get(keyOf(pr))
    if (known) pr.waiting = known.waiting
  }
}

// Ten PRs of 100 threads with 51 comments each keeps a batch well under GitHub's limit on nodes per query.
const TURNS_BATCH = 10

/**
 * How many review threads are waiting for you on each PR, keyed `repo#number`, reading the same comments per thread as
 * the PR panel. PRs whose lookup failed are left out.
 */
async function threadsWaiting(items: readonly { pr: { repo: string; number: number }; byOthers: boolean }[]) {
  const counts = new Map<string, number>()
  const batches: (typeof items)[] = []
  for (let i = 0; i < items.length; i += TURNS_BATCH) batches.push(items.slice(i, i + TURNS_BATCH))
  await Promise.all(
    batches.map(async (batch) => {
      const fields = batch.map(({ pr }, i) => {
        const [owner, name] = pr.repo.split("/")
        return `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${pr.number}) { reviewThreads(first: 100) { nodes { isResolved head: comments(first: 1) { nodes { id viewerDidAuthor state } } comments(last: ${THREAD_LATEST}) { nodes { id viewerDidAuthor state } } } } } }`
      })
      const output = await run("gh", ["api", "graphql", "-f", `query=query { ${fields.join(" ")} }`])
      const parsed = decodeJson(TurnsResult, output.stdout)
      if (!parsed) return
      const data = parsed.data
      batch.forEach(({ pr, byOthers }, i) => {
        const threads = data?.[`p${i}`]?.pullRequest?.reviewThreads?.nodes
        if (!threads) return
        // The same comments the PR panel reads: the first one, then the latest page.
        const waiting = threads.filter((thread) => {
          const head = thread.head?.nodes?.at(0)
          const latest = thread.comments?.nodes ?? []
          const nodes = head && latest.at(0)?.id !== head.id ? [head, ...latest] : latest
          return waitingForViewer({ resolved: thread.isResolved !== false, comments: turnsOf(nodes) }, !byOthers)
        }).length
        counts.set(`${pr.repo}#${pr.number}`, waiting)
      })
    }),
  )
  return counts
}
