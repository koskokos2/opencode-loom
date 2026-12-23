import { Schema } from "effect"
import { decodeJson } from "../decode"
import type { PullRequestDetails } from "../rpc/github-types"
import { THREAD_COMMENTS, ThreadCommentNode } from "./conversation"
import { run } from "./gh"

/** A PR's checks, a page at a time, for a `contexts(first: 100)` connection. */
export const CHECKS_PAGE = `{
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on CheckRun {
      databaseId
      checkSuite { workflowRun { databaseId } }
      name
      status
      conclusion
      detailsUrl
      startedAt
      completedAt
    }
    ... on StatusContext {
      context
      state
      targetUrl
    }
  }
}`
/** A PR's review threads, a page at a time, for a `reviewThreads(first: 100)` connection. */
export const THREADS_PAGE = `{
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes {
    id
    isResolved
    isOutdated
    path
    line
    originalLine
    startLine
    originalStartLine
    diffSide
    ${THREAD_COMMENTS}
  }
}`

const NullableNumber = Schema.NullOr(Schema.Number)
const ThreadNode = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: NullableNumber,
  originalLine: NullableNumber,
  startLine: NullableNumber,
  originalStartLine: NullableNumber,
  diffSide: Schema.optional(Schema.NullOr(Schema.String)),
  head: Schema.Struct({ nodes: Schema.Array(ThreadCommentNode) }),
  comments: Schema.Struct({
    totalCount: Schema.Number,
    pageInfo: Schema.Struct({ startCursor: Schema.NullOr(Schema.String) }),
    nodes: Schema.Array(ThreadCommentNode),
  }),
})

const pageFields = {
  totalCount: Schema.optional(Schema.Number),
  pageInfo: Schema.optional(
    Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
}
/** Checks stay undecoded, so a kind of check Loom doesn't know is left out rather than failing the PR. */
export const ChecksPage = Schema.Struct({ ...pageFields, nodes: Schema.optional(Schema.Array(Schema.Unknown)) })
export const ThreadsPage = Schema.Struct({ ...pageFields, nodes: Schema.Array(ThreadNode) })
type Page<T> = {
  totalCount?: number
  pageInfo?: { hasNextPage: boolean; endCursor?: string | null }
  nodes?: readonly T[]
}

const PAGES_QUERY = `query($id: ID!, $checks: Boolean!, $threads: Boolean!, $checksAfter: String, $threadsAfter: String) {
  node(id: $id) {
    ... on PullRequest {
      headRefOid
      commits(last: 1) @include(if: $checks) {
        nodes { commit { statusCheckRollup { contexts(first: 100, after: $checksAfter) ${CHECKS_PAGE} } } }
      }
      reviewThreads(first: 100, after: $threadsAfter) @include(if: $threads) ${THREADS_PAGE}
    }
  }
}`
const PagesResult = Schema.Struct({
  data: Schema.Struct({
    node: Schema.Struct({
      headRefOid: Schema.String,
      commits: Schema.optional(
        Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              commit: Schema.Struct({ statusCheckRollup: Schema.NullOr(Schema.Struct({ contexts: ChecksPage })) }),
            }),
          ),
        }),
      ),
      reviewThreads: Schema.optional(ThreadsPage),
    }),
  }),
})

// An open panel reads its PR every 30 seconds, and each page is another request against GitHub's quota.
const MAX_PAGES = 5

/** The items of one paged list so far, and where its next page starts. */
function collect<T>(first: Page<T> | undefined) {
  const items: T[] = []
  let total = 0
  let more = false
  let after: string | undefined
  const add = (page: Page<T> | undefined) => {
    items.push(...(page?.nodes ?? []))
    total = page?.totalCount ?? total
    more = !!page?.pageInfo?.hasNextPage
    after = (more && page?.pageInfo?.endCursor) || undefined
  }
  add(first)
  return {
    items,
    add,
    after: () => after,
    missing: () => (more ? Math.max(total - items.length, 1) : 0),
  }
}

/**
 * All of a PR's checks and review threads, given the first page of each. `missing` counts what was left out: past the
 * page limit, after a page that couldn't be read, or once the PR moved off `sha`, whose checks these are.
 */
export async function remainingPages(
  id: string,
  sha: string,
  firstChecks: typeof ChecksPage.Type | undefined,
  firstThreads: typeof ThreadsPage.Type,
) {
  const checks = collect(firstChecks)
  const threads = collect(firstThreads)
  for (let page = 1; page < MAX_PAGES && (checks.after() || threads.after()); page++) {
    const checksAfter = checks.after()
    const threadsAfter = threads.after()
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${PAGES_QUERY}`,
      "-f",
      `id=${id}`,
      "-F",
      `checks=${!!checksAfter}`,
      "-F",
      `threads=${!!threadsAfter}`,
      ...(checksAfter ? ["-f", `checksAfter=${checksAfter}`] : []),
      ...(threadsAfter ? ["-f", `threadsAfter=${threadsAfter}`] : []),
    ])
    const node = output.code === 0 ? decodeJson(PagesResult, output.stdout)?.data.node : undefined
    if (!node || node.headRefOid !== sha) break
    const nextChecks = node.commits?.nodes.at(0)?.commit.statusCheckRollup?.contexts
    if ((checksAfter && !nextChecks) || (threadsAfter && !node.reviewThreads)) break
    if (nextChecks) checks.add(nextChecks)
    if (node.reviewThreads) threads.add(node.reviewThreads)
  }
  const missing: NonNullable<NonNullable<PullRequestDetails["pr"]>["missing"]> = {
    ...(checks.missing() ? { checks: checks.missing() } : {}),
    ...(threads.missing() ? { threads: threads.missing() } : {}),
  }
  return { checks: checks.items, threads: threads.items, ...(Object.keys(missing).length ? { missing } : {}) }
}
