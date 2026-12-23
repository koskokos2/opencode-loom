import { Schema } from "effect"
import { decode } from "../decode"
import { dropOldest } from "../lru"
import type { SprintPullRequest } from "../rpc/linear-types"
import type { PullRequest, PullRequests, PullRequestStatuses } from "../rpc/github-types"
import { failureText, isLoggedOut, type Output, parseOutput, run, UNEXPECTED_OUTPUT } from "./gh"
import { partlyRefused, refusedNotice, unansweredAliases } from "./refused"
import { currentName, noteName } from "./repo-names"
import { folderRepos, foldersFor, LISTED_FRESH_MS } from "./repos"
import { addOwnWaiting, settleMoreThreads } from "./thread-turns"

const MAX_PRS = 50
// Asking for comments here, beyond their count, would multiply the list's cost; addWaiting looks them up instead.
const LIST_THREAD_FIELDS = "reviewThreads(first: 100) { totalCount nodes { isResolved comments { totalCount } } }"
// Only handles for palette matching, not the full reviewer cards.
const PALETTE_FIELDS = `headRefOid latestReviews(first: 20) { nodes { author { login } } }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { combinedSlug } } } }`

const PR_LIST_FIELDS = `nodes {
      ... on PullRequest {
        number
        title
        url
        isDraft
        updatedAt
        headRefName
        baseRefName
        isCrossRepository
        reviewDecision
        author { login }
        repository { nameWithOwner }
        comments { totalCount }
        ${LIST_THREAD_FIELDS}
        ${PALETTE_FIELDS}
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }`

const QUERY = `query($q: String!, $r: String!, $n: Int!) {
  viewer { login }
  mine: search(query: $q, type: ISSUE, first: $n) { ${PR_LIST_FIELDS} }
  requested: search(query: $r, type: ISSUE, first: $n) { ${PR_LIST_FIELDS} }
}`

const Count = Schema.Struct({ totalCount: Schema.Number })
const Handle = Schema.NullOr(
  Schema.Struct({ login: Schema.optional(Schema.String), combinedSlug: Schema.optional(Schema.String) }),
)
const Commits = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      commit: Schema.Struct({ statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })) }),
    }),
  ),
})
// The light and by-number queries leave out the review decision and checks, which their lists leave empty.
const Node = Schema.Struct({
  id: Schema.optional(Schema.String),
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  isDraft: Schema.Boolean,
  updatedAt: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.optional(Schema.String),
  baseRefName: Schema.String,
  isCrossRepository: Schema.Boolean,
  state: Schema.optional(Schema.String),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
  latestReviews: Schema.optional(
    Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Schema.Struct({ author: Handle }))) })),
  ),
  reviewRequests: Schema.optional(
    Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Schema.Struct({ requestedReviewer: Handle }))) })),
  ),
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  comments: Count,
  reviewThreads: Schema.Struct({
    totalCount: Schema.optional(Schema.Number),
    nodes: Schema.Array(Schema.Struct({ isResolved: Schema.Boolean, comments: Count })),
  }),
  commits: Schema.optional(Commits),
})
type Node = typeof Node.Type
// Search results that aren't pull requests come back as empty objects, so nodes are read one by one.
const Search = Schema.optional(Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })))
const Viewer = Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.optional(Schema.String) })))
const ListResult = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Struct({ viewer: Viewer, mine: Search, requested: Search }))),
})
const LightResult = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Struct({ viewer: Viewer, search: Search }))),
})
const StatusResult = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Struct({ nodes: Schema.optional(Schema.Array(Schema.Unknown)) }))),
})
const StatusNode = Schema.Struct({
  id: Schema.optional(Schema.String),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  mergeStateStatus: Schema.optional(Schema.String),
  commits: Schema.optional(Commits),
})
// Missing repos or PRs come back as errors beside the data that did resolve.
const RefResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Record(
        Schema.String,
        Schema.NullOr(
          Schema.Struct({ login: Schema.optional(Schema.String), pullRequest: Schema.optional(Schema.Unknown) }),
        ),
      ),
    ),
  ),
})

const toPullRequests = (nodes: readonly unknown[] | undefined): PullRequest[] =>
  (nodes ?? [])
    .flatMap((node) => decode(Node, node) ?? [])
    .map(toPullRequest)
    .sort((a, b) => b.updated - a.updated)

/** Whether a pull request that did come back can't be shown, as a field its row needs was refused. */
const dropped = (nodes: readonly unknown[] | undefined) =>
  !!nodes?.some((node) => !!node && Object.keys(node).length > 0 && !decode(Node, node))

const toPullRequest = (node: Node): PullRequest => {
  const threads = node.reviewThreads.nodes
  const reviewers = [
    ...new Set(
      [
        ...(node.latestReviews?.nodes ?? []).map((r) => r?.author?.login),
        ...(node.reviewRequests?.nodes ?? []).map(
          (r) => r?.requestedReviewer?.login ?? r?.requestedReviewer?.combinedSlug,
        ),
      ].filter((name): name is string => !!name),
    ),
  ]
  return {
    ...(reviewers.length ? { reviewers } : {}),
    ...(node.headRefOid ? { headSha: node.headRefOid } : {}),
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    url: node.url,
    draft: node.isDraft,
    branch: node.headRefName,
    base: node.baseRefName,
    fork: node.isCrossRepository,
    updated: Date.parse(node.updatedAt),
    review: node.reviewDecision ?? "",
    checks: node.commits?.nodes.at(0)?.commit.statusCheckRollup?.state ?? "",
    comments: node.comments.totalCount + threads.reduce((sum, thread) => sum + thread.comments.totalCount, 0),
    unresolved: threads.filter((thread) => !thread.isResolved).length,
    ...((node.reviewThreads.totalCount ?? 0) > threads.length ? { moreThreads: true } : {}),
    ...(node.author?.login ? { author: node.author.login } : {}),
    ...(node.id ? { id: node.id } : {}),
  }
}

const searchScopes = (list: readonly string[]) => {
  const scope = list.map((repo) => `repo:${repo}`)
  return {
    mine: ["is:pr", "is:open", "author:@me", ...scope].join(" "),
    requested: ["is:pr", "is:open", "draft:false", "review-requested:@me", ...scope].join(" "),
  }
}

const ghFailed = (output: Output, list: string[], folders: Record<string, string[]>): PullRequests | undefined => {
  if (output.code === "ENOENT") return { status: "missing", repos: list, folders, prs: [] }
  if (output.code === 0) return undefined
  const message = `${output.stderr}\n${output.stdout}`.trim()
  return { status: isLoggedOut(output) ? "logged-out" : "error", message, repos: list, folders, prs: [] }
}

/**
 * In the GitHub repos behind these folders: the `gh` user's open and draft pull requests, and other open pull requests
 * waiting on their review.
 */
export async function pullRequests(directories: readonly string[]): Promise<PullRequests> {
  const { folders, list } = await folderRepos(directories, LISTED_FRESH_MS)
  if (list.length === 0) return { status: "ok", repos: [], folders, prs: [], requested: [] }

  const { mine, requested } = searchScopes(list)
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${QUERY}`,
    "-f",
    `q=${mine}`,
    "-f",
    `r=${requested}`,
    "-F",
    `n=${MAX_PRS}`,
  ])
  const data = parseOutput(ListResult, output.stdout)?.data
  const failure = data?.mine && data.requested && partlyRefused(output) ? undefined : ghFailed(output, list, folders)
  if (failure) return failure
  if (!data) return { status: "error", message: UNEXPECTED_OUTPUT, repos: list, folders, prs: [] }
  const prs = toPullRequests(data.mine?.nodes)
  const asked = toPullRequests(data.requested?.nodes)
  const viewer = data.viewer?.login ?? ""
  await addOwnWaiting(prs, viewer)
  for (const pr of asked) settleMoreThreads(pr, viewer, pr.updated)
  const named = await foldersFor(directories, { folders, list }, [...prs, ...asked])
  const notice = refusedNotice(output, dropped(data.mine?.nodes) || dropped(data.requested?.nodes))
  return {
    status: "ok",
    repos: named.list,
    folders: named.folders,
    prs,
    requested: asked,
    ...(notice ? { notice } : {}),
  }
}

// GitHub works out a review decision per PR at query time, which makes it the slowest field by far; the list leaves it
// and the check rollup to pullRequestStatuses so rows can show first.
const PR_LIST_LIGHT_FIELDS = `nodes {
      ... on PullRequest {
        id
        number
        title
        url
        isDraft
        updatedAt
        headRefName
        baseRefName
        isCrossRepository
        author { login }
        repository { nameWithOwner }
        comments { totalCount }
        ${LIST_THREAD_FIELDS}
        ${PALETTE_FIELDS}
      }
    }`

const LIGHT_QUERY = `query($q: String!, $n: Int!) { viewer { login } search(query: $q, type: ISSUE, first: $n) { ${PR_LIST_LIGHT_FIELDS} } }`

/**
 * One half of pullRequests, `only` the user's own PRs (in `prs`) or those waiting on their review (in `requested`),
 * without review decisions and checks (left empty, with `partial` set) so it returns sooner. Each PR carries its `id`
 * for pullRequestStatuses.
 */
export async function pullRequestList(
  directories: readonly string[],
  only: "mine" | "requested",
): Promise<PullRequests> {
  const { folders, list } = await folderRepos(directories, LISTED_FRESH_MS)
  if (list.length === 0) return { status: "ok", repos: [], folders, prs: [], requested: [], partial: false }

  const query = searchScopes(list)[only]
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${LIGHT_QUERY}`,
    "-f",
    `q=${query}`,
    "-F",
    `n=${MAX_PRS}`,
  ])
  const data = parseOutput(LightResult, output.stdout)?.data
  const failure = data?.search && partlyRefused(output) ? undefined : ghFailed(output, list, folders)
  if (failure) return failure
  if (!data) return { status: "error", message: UNEXPECTED_OUTPUT, repos: list, folders, prs: [] }
  const found = toPullRequests(data.search?.nodes).map((pr) => ({ ...pr, review: "", checks: "" }))
  const viewer = data.viewer?.login ?? ""
  if (only === "mine") await addOwnWaiting(found, viewer)
  else for (const pr of found) settleMoreThreads(pr, viewer, pr.updated)
  const named = await foldersFor(directories, { folders, list }, found)
  const notice = refusedNotice(output, dropped(data.search?.nodes))
  const base = {
    status: "ok",
    repos: named.list,
    folders: named.folders,
    partial: true,
    ...(notice ? { notice } : {}),
  } as const
  return only === "mine" ? { ...base, prs: found } : { ...base, prs: [], requested: found }
}

// GitHub works out the merge state when asked, which makes a batch roughly 0.7s slower, so it's only asked for when
// wanted.
const statusQuery = (merge: boolean) => `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest { id reviewDecision ${merge ? "mergeStateStatus " : ""}commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
  }
}`
// Small batches queried side by side finish well before one large one.
const STATUS_BATCH = 5

/**
 * Review decision and check rollup for each pull request id, plus the merge state with `merge`; ids GitHub couldn't
 * resolve are left out.
 */
export async function pullRequestStatuses(ids: readonly string[], merge = false): Promise<PullRequestStatuses> {
  const unique = [...new Set(ids)].slice(0, MAX_PRS * 2)
  const batches: string[][] = []
  for (let i = 0; i < unique.length; i += STATUS_BATCH) batches.push(unique.slice(i, i + STATUS_BATCH))
  const outputs = await Promise.all(
    batches.map((batch) =>
      run("gh", [
        "api",
        "graphql",
        "-f",
        `query=${statusQuery(merge)}`,
        ...batch.flatMap((id) => ["-f", `ids[]=${id}`]),
      ]),
    ),
  )
  const statuses: PullRequestStatuses["statuses"] = {}
  let failed: Output | undefined
  for (const output of outputs) {
    if (output.code !== 0 && !partlyRefused(output)) {
      failed ??= output
      continue
    }
    const nodes = parseOutput(StatusResult, output.stdout)?.data?.nodes
    if (!nodes) {
      failed ??= { code: 1, stdout: "", stderr: UNEXPECTED_OUTPUT }
      continue
    }
    for (const node of nodes.map((item) => decode(StatusNode, item))) {
      if (!node?.id) continue
      statuses[node.id] = {
        review: node.reviewDecision ?? "",
        checks: node.commits?.nodes.at(0)?.commit.statusCheckRollup?.state ?? "",
        ...(merge ? { mergeState: node.mergeStateStatus ?? "" } : {}),
      }
    }
  }
  if (failed && Object.keys(statuses).length === 0)
    return { status: "error", message: `${failed.stderr}\n${failed.stdout}`.trim(), statuses }
  return { status: "ok", statuses }
}

// Pull requests by repo and number, light fields only, as one aliased query per batch.
const REF_BATCH = 25
const REF_FIELDS = `id number title url isDraft updatedAt headRefName baseRefName isCrossRepository
  author { login } repository { nameWithOwner } comments { totalCount }
  ${LIST_THREAD_FIELDS} ${PALETTE_FIELDS}`
// Merged PRs no longer change, so they're looked up once per process.
const mergedPrs = new Map<string, SprintPullRequest>()
const PRS_KEPT = 500
// Open and closed PRs from the last lookups, which `reuse` takes while they're this recent. A closed one can be reopened,
// but seldom is.
const recentPrs = new Map<string, { at: number; viewer: string; pr: SprintPullRequest }>()
const CLOSED_REUSE_MS = 5 * 60_000
const OPEN_REUSE_MS = 60_000
const recentKey = (repo: string, number: number) => `${currentName(repo).toLowerCase()}#${number}`

/** Looks a pull request up again once its details show it was closed, merged or reopened since. */
export const forgetOutdated = (repo: string, number: number, state: string) => {
  const recent = recentPrs.get(recentKey(repo, number))
  if (recent && recent.pr.state !== state.toLowerCase()) recentPrs.delete(recentKey(repo, number))
}

const refQuery = (count: number) => {
  const vars = Array.from({ length: count }, (_, i) => `$o${i}: String!, $r${i}: String!, $n${i}: Int!`).join(", ")
  const fields = Array.from(
    { length: count },
    (_, i) => `p${i}: repository(owner: $o${i}, name: $r${i}) { pullRequest(number: $n${i}) { state ${REF_FIELDS} } }`,
  ).join("\n")
  return `query(${vars}) {\nviewer { login }\n${fields}\n}`
}

/**
 * Open, merged and closed pull requests by repo and number, without review decisions and checks (left empty for
 * pullRequestStatuses). PRs GitHub can't find are left out. `status` reports a failure when none of the lookups got an
 * answer, whatever was known without them. When only some did, the others' PRs are as last seen, if they were, and
 * `message` says what went wrong. A renamed repository's PRs come back under its current name, which `currentName` then
 * gives for the one asked for.
 * `reuse` takes PRs looked up a moment ago as they were, for repeat requests while a list fills in.
 */
export async function pullRequestsByRef(
  refs: readonly { repo: string; number: number }[],
  reuse = false,
): Promise<{ status: "ok" | "missing" | "logged-out" | "error"; message?: string; prs: SprintPullRequest[] }> {
  const keyOf = recentKey
  const unique = [...new Map(refs.map((ref) => [keyOf(ref.repo, ref.number), ref])).values()]
  const found: SprintPullRequest[] = []
  // The panel can count a PR's threads while it's kept here, so each use works on a copy.
  const add = (pr: SprintPullRequest, viewer: string) => {
    const row = { ...pr }
    settleMoreThreads(row, viewer, row.updated)
    found.push(row)
  }
  const now = Date.now()
  const wanted = unique.filter((ref) => {
    const key = keyOf(ref.repo, ref.number)
    const recent = recentPrs.get(key)
    const keep = !reuse ? 0 : recent?.pr.state === "closed" ? CLOSED_REUSE_MS : OPEN_REUSE_MS
    const merged = mergedPrs.get(key)
    if (merged) found.push(merged)
    else if (recent && keep && now - recent.at < keep) add(recent.pr, recent.viewer)
    else return true
    return false
  })
  const batches: (typeof wanted)[] = []
  for (let i = 0; i < wanted.length; i += REF_BATCH) batches.push(wanted.slice(i, i + REF_BATCH))
  const outputs = await Promise.all(
    batches.map((batch) =>
      run("gh", [
        "api",
        "graphql",
        "-f",
        `query=${refQuery(batch.length)}`,
        ...batch.flatMap((ref, i) => {
          const [owner, name] = ref.repo.split("/")
          return ["-f", `o${i}=${owner}`, "-f", `r${i}=${name}`, "-F", `n${i}=${ref.number}`]
        }),
      ]),
    ),
  )
  let failed: Output | undefined
  const unread: typeof wanted = []
  for (const [batch, output] of outputs.entries()) {
    const parsed = parseOutput(RefResult, output.stdout)
    if (!parsed?.data) {
      failed ??= output
      unread.push(...batches[batch])
      continue
    }
    const unanswered = unansweredAliases(output)
    const viewer = parsed.data.viewer?.login ?? ""
    for (const [i, ref] of batches[batch].entries()) {
      const node = decode(Node, parsed.data[`p${i}`]?.pullRequest)
      if (!node) {
        if (unanswered(`p${i}`)) {
          failed ??= output
          unread.push(ref)
        }
        continue
      }
      noteName(ref.repo, node.repository)
      const state = node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open"
      const item: SprintPullRequest = { ...toPullRequest(node), review: "", checks: "", state }
      if (state === "merged") {
        if (mergedPrs.size >= PRS_KEPT) dropOldest(mergedPrs)
        mergedPrs.set(keyOf(item.repo, item.number), item)
      } else {
        if (recentPrs.size >= PRS_KEPT) dropOldest(recentPrs)
        recentPrs.set(keyOf(item.repo, item.number), { at: now, viewer, pr: item })
      }
      add(item, viewer)
    }
  }
  if (!failed) return { status: "ok", prs: found }
  const failure = refsFailure(failed)
  if (unread.length === wanted.length) return { ...failure, prs: [] }
  for (const ref of unread) {
    const last = recentPrs.get(keyOf(ref.repo, ref.number))
    if (last) add(last.pr, last.viewer)
  }
  return { status: "ok", message: failure.message, prs: found }
}

const refsFailure = (output: Output): { status: "missing" | "logged-out" | "error"; message: string } => {
  if (output.code === "ENOENT") return { status: "missing", message: "Install the GitHub CLI to list pull requests." }
  if (isLoggedOut(output))
    return { status: "logged-out", message: "Sign in to the GitHub CLI with gh auth login to list pull requests." }
  return { status: "error", message: failureText(output).split("\n")[0] || UNEXPECTED_OUTPUT }
}
