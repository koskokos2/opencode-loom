import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  BranchPullRequest,
  BranchPullRequests,
  ReviewPrItem,
  ReviewPrSearch,
  GitResult,
  PrCheck,
  ConversationCursors,
  OlderConversation,
  PrConversationComment,
  PrReviewer,
  PullRequest,
  PrFilePatch,
  PrFilePatches,
  PullRequestDetails,
  PullRequests,
  PullRequestStatuses,
  EarlierThreadComments,
  ReviewComment,
  SprintPullRequest,
} from "./rpc"
import { readCodeOwnersPage } from "./codeowners"
import { namedBySlug, parseReviewers, renameTeams, REVIEWER_FIELDS, type CodeOwnersInput } from "./reviewers"
import { waitingForViewer } from "./review-threads"
import { setTask } from "./task-list"

const TIMEOUT_MS = 30_000
const MAX_PRS = 50
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }

type Output = { code: number | string; stdout: string; stderr: string }

const run = (command: string, args: string[], maxBuffer = 8 * 1024 * 1024) =>
  new Promise<Output>((resolve) => {
    execFile(command, args, { timeout: TIMEOUT_MS, maxBuffer, env: ENV }, (error, stdout, stderr) => {
      const code = error ? ((error as NodeJS.ErrnoException).code ?? 1) : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
  })

const UNEXPECTED_OUTPUT = "Unexpected response from GitHub CLI"
// What `gh` prints when it has no valid sign-in.
const LOGGED_OUT = /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i
/** `gh`'s JSON output, or undefined when it isn't JSON, such as an HTML error page from a proxy. */
const parseOutput = <T>(stdout: string): T | undefined => {
  try {
    return JSON.parse(stdout) as T
  } catch {
    return undefined
  }
}

// "git@github.com:owner/repo.git", "https://github.com/owner/repo(.git)" and "ssh://git@github.com/owner/repo".
export const githubRepo = (url: string) => {
  // `github.com` must start the host, so look-alikes such as notgithub.com don't count.
  const match = /(?:^|[@/])github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? `${match[1]}/${match[2]}` : undefined
}

const repos = new Map<string, string | null>()
/** The local branch a PR is checked out to for review; a fork's branch gets its owner as a prefix. */
export const reviewBranchName = (head: string, forkOwner?: string) => (forkOwner ? `${forkOwner}/${head}` : head)

export const repoOf = async (directory: string) => {
  if (repos.has(directory)) return repos.get(directory) ?? undefined
  const output = await run("git", ["-C", directory, "remote", "get-url", "origin"])
  const repo = output.code === 0 ? githubRepo(output.stdout) : undefined
  repos.set(directory, repo ?? null)
  return repo
}

const remoteRepos = new Map<string, { at: number; remotes: { name: string; repo: string }[] }>()
const REMOTES_FRESH_MS = 60_000
/** The GitHub repo of each of the folder's remotes, `origin` first; read again after a minute, as remotes get added. */
export const remotesOf = async (directory: string) => {
  const known = remoteRepos.get(directory)
  if (known && Date.now() - known.at < REMOTES_FRESH_MS) return known.remotes
  const output = await run("git", ["-C", directory, "remote", "-v"])
  const remotes: { name: string; repo: string }[] = []
  for (const line of output.code === 0 ? output.stdout.split("\n") : []) {
    const [name, url, kind] = line.split(/\s+/)
    if (kind !== "(fetch)" || !name || !url) continue
    const repo = githubRepo(url)
    if (repo && !remotes.some((item) => item.name === name)) remotes.push({ name, repo })
  }
  remotes.sort((a, b) => (a.name === "origin" ? -1 : b.name === "origin" ? 1 : 0))
  remoteRepos.set(directory, { at: Date.now(), remotes })
  return remotes
}

type TurnComment = { viewerDidAuthor?: boolean; state?: string }
const turnsOf = (nodes: readonly TurnComment[] | undefined) =>
  (nodes ?? []).map((comment) => ({ byViewer: !!comment.viewerDidAuthor, pending: comment.state === "PENDING" }))
// Asking for comments here, beyond their count, would multiply the list's cost; addWaiting looks them up instead.
const LIST_THREAD_FIELDS = "reviewThreads(first: 100) { nodes { isResolved comments { totalCount } } }"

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
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }`

const QUERY = `query($q: String!, $r: String!, $n: Int!) {
  viewer { login }
  mine: search(query: $q, type: ISSUE, first: $n) { ${PR_LIST_FIELDS} }
  requested: search(query: $r, type: ISSUE, first: $n) { ${PR_LIST_FIELDS} }
}`

type Node = {
  id?: string
  number: number
  title: string
  url: string
  isDraft: boolean
  updatedAt: string
  headRefName: string
  baseRefName: string
  isCrossRepository: boolean
  reviewDecision: string | null
  author: { login: string } | null
  repository: { nameWithOwner: string }
  comments: { totalCount: number }
  reviewThreads: { nodes: { isResolved: boolean; comments: { totalCount: number } }[] }
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const toPullRequests = (nodes: Partial<Node>[] | undefined): PullRequest[] =>
  (nodes ?? [])
    .filter((node): node is Node => typeof node.number === "number")
    .map((node) => {
      const threads = node.reviewThreads.nodes
      return {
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
        checks: node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? "",
        comments: node.comments.totalCount + threads.reduce((sum, thread) => sum + thread.comments.totalCount, 0),
        unresolved: threads.filter((thread) => !thread.isResolved).length,
        ...(node.author?.login ? { author: node.author.login } : {}),
        ...(node.id ? { id: node.id } : {}),
      }
    })
    .sort((a, b) => b.updated - a.updated)

export const folderRepos = async (directories: readonly string[]) => {
  const found = await Promise.all(directories.map(async (directory) => [directory, await repoOf(directory)] as const))
  const folders: Record<string, string[]> = {}
  for (const [directory, repo] of found) if (repo) folders[repo] = [...(folders[repo] ?? []), directory]
  return { folders, list: Object.keys(folders).sort() }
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
  const loggedOut = LOGGED_OUT.test(message)
  return { status: loggedOut ? "logged-out" : "error", message, repos: list, folders, prs: [] }
}

/**
 * In the GitHub repos behind these folders: the `gh` user's open and draft pull requests, and other open pull requests
 * waiting on their review.
 */
export async function pullRequests(directories: readonly string[]): Promise<PullRequests> {
  const { folders, list } = await folderRepos(directories)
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
  const failure = ghFailed(output, list, folders)
  if (failure) return failure

  type Search = { nodes: Partial<Node>[] } | null
  const data = parseOutput<{ data?: { viewer?: { login?: string }; mine: Search; requested: Search } }>(
    output.stdout,
  )?.data
  if (!data) return { status: "error", message: UNEXPECTED_OUTPUT, repos: list, folders, prs: [] }
  const prs = toPullRequests(data.mine?.nodes)
  await addOwnWaiting(prs, data.viewer?.login ?? "")
  return {
    status: "ok",
    repos: list,
    folders,
    prs,
    requested: toPullRequests(data.requested?.nodes),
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
  const { folders, list } = await folderRepos(directories)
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
  const failure = ghFailed(output, list, folders)
  if (failure) return failure
  const data = parseOutput<{ data?: { viewer?: { login?: string }; search: { nodes: Partial<Node>[] } | null } }>(
    output.stdout,
  )?.data
  if (!data) return { status: "error", message: UNEXPECTED_OUTPUT, repos: list, folders, prs: [] }
  const found = toPullRequests(
    data.search?.nodes.map((node) => ({ ...node, reviewDecision: null, commits: { nodes: [] } })),
  )
  if (only === "mine") await addOwnWaiting(found, data.viewer?.login ?? "")
  return only === "mine"
    ? { status: "ok", repos: list, folders, prs: found, partial: true }
    : { status: "ok", repos: list, folders, prs: [], requested: found, partial: true }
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
    if (output.code !== 0) {
      failed ??= output
      continue
    }
    type StatusNode = Partial<Pick<Node, "reviewDecision" | "commits">> & { id?: string; mergeStateStatus?: string }
    const nodes = parseOutput<{ data?: { nodes?: (StatusNode | null)[] } }>(output.stdout)?.data?.nodes
    if (!nodes) {
      failed ??= { code: 1, stdout: "", stderr: UNEXPECTED_OUTPUT }
      continue
    }
    for (const node of nodes) {
      if (!node?.id) continue
      statuses[node.id] = {
        review: node.reviewDecision ?? "",
        checks: node.commits?.nodes[0]?.commit.statusCheckRollup?.state ?? "",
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
  ${LIST_THREAD_FIELDS}`
// Merged and closed PRs no longer change, so they're looked up once per process.
const settledPrs = new Map<string, SprintPullRequest>()
const SETTLED_KEPT = 500
// Open PRs from the last lookups, which `reuse` takes while they're this recent.
const openPrs = new Map<string, { at: number; pr: SprintPullRequest }>()
const OPEN_REUSE_MS = 60_000

const refQuery = (count: number) => {
  const vars = Array.from({ length: count }, (_, i) => `$o${i}: String!, $r${i}: String!, $n${i}: Int!`).join(", ")
  const fields = Array.from(
    { length: count },
    (_, i) => `p${i}: repository(owner: $o${i}, name: $r${i}) { pullRequest(number: $n${i}) { state ${REF_FIELDS} } }`,
  ).join("\n")
  return `query(${vars}) {\n${fields}\n}`
}

/**
 * Open, merged and closed pull requests by repo and number, without review decisions and checks (left empty for
 * pullRequestStatuses). PRs GitHub can't find are left out; `status` reports a failure only when nothing could load.
 * `reuse` takes open PRs looked up in the last minute as they were, for repeat requests while a list fills in.
 */
export async function pullRequestsByRef(
  refs: readonly { repo: string; number: number }[],
  reuse = false,
): Promise<{ status: "ok" | "missing" | "logged-out" | "error"; message?: string; prs: SprintPullRequest[] }> {
  const keyOf = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`
  const unique = [...new Map(refs.map((ref) => [keyOf(ref.repo, ref.number), ref])).values()]
  const found: SprintPullRequest[] = []
  const now = Date.now()
  const wanted = unique.filter((ref) => {
    const key = keyOf(ref.repo, ref.number)
    const known = settledPrs.get(key) ?? (reuse ? openPrs.get(key) : undefined)
    const pr = known && "pr" in known ? (now - known.at < OPEN_REUSE_MS ? known.pr : undefined) : known
    if (pr) found.push(pr)
    return !pr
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
  for (const output of outputs) {
    // Missing repos or PRs come back as errors beside the data that did resolve.
    const parsed = (() => {
      try {
        return JSON.parse(output.stdout) as {
          data?: Record<string, { pullRequest: (Partial<Node> & { state?: string }) | null } | null>
        }
      } catch {
        return undefined
      }
    })()
    if (!parsed?.data) {
      failed ??= output
      continue
    }
    for (const entry of Object.values(parsed.data)) {
      const node = entry?.pullRequest
      if (!node || typeof node.number !== "number") continue
      const [pr] = toPullRequests([{ ...node, reviewDecision: null, commits: { nodes: [] } }])
      if (!pr) continue
      const state = node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open"
      const item = { ...pr, state } as SprintPullRequest
      if (state !== "open") {
        if (settledPrs.size >= SETTLED_KEPT) settledPrs.delete(settledPrs.keys().next().value!)
        settledPrs.set(keyOf(item.repo, item.number), item)
      } else {
        if (openPrs.size >= SETTLED_KEPT) openPrs.delete(openPrs.keys().next().value!)
        openPrs.set(keyOf(item.repo, item.number), { at: now, pr: item })
      }
      found.push(item)
    }
  }
  if (failed && found.length === 0 && wanted.length > 0) {
    const failure = ghFailed(failed, [], {})
    return {
      status: failure?.status ?? "error",
      message: failure?.message ?? `${failed.stderr}\n${failed.stdout}`.trim(),
      prs: [],
    }
  }
  return { status: "ok", prs: found }
}

const COMMENT_NODE_FIELDS =
  "id author { login __typename avatarUrl(size: 40) } body createdAt lastEditedAt url viewerCanUpdate viewerCanDelete"
const REVIEW_NODE_FIELDS =
  "id author { login __typename avatarUrl(size: 40) } state body submittedAt lastEditedAt url viewerCanUpdate"

// Comments and review summaries, newest 50 of each; `before` pages back to older ones.
const CONVERSATION_FIELDS = `comments(last: 50) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${COMMENT_NODE_FIELDS} }
      }
      reviews(last: 50) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${REVIEW_NODE_FIELDS} }
      }`

type ConversationPage<T> = { pageInfo?: { hasPreviousPage: boolean; startCursor: string | null }; nodes?: T[] }
type CommentNode = {
  id: string
  author: ActorNode
  body: string
  createdAt: string
  lastEditedAt: string | null
  url: string
  viewerCanUpdate?: boolean
  viewerCanDelete?: boolean
}
type ReviewNode = {
  id: string
  author: ActorNode
  state: string
  body: string
  submittedAt: string | null
  lastEditedAt: string | null
  url: string
  viewerCanUpdate?: boolean
}

const parseConversation = (node: {
  comments?: ConversationPage<CommentNode>
  reviews?: ConversationPage<ReviewNode>
}): PrConversationComment[] =>
  [
    ...(node.comments?.nodes ?? [])
      .filter((comment) => comment.body.trim().length > 0)
      .map((comment) => ({
        id: comment.id,
        author: comment.author?.login ?? "ghost",
        ...(comment.author?.avatarUrl ? { avatarUrl: comment.author.avatarUrl } : {}),
        isBot: comment.author?.__typename === "Bot",
        body: comment.body,
        created: Date.parse(comment.createdAt),
        ...(comment.lastEditedAt ? { edited: Date.parse(comment.lastEditedAt) } : {}),
        url: comment.url,
        ...(comment.viewerCanUpdate ? { canEdit: true } : {}),
        ...(comment.viewerCanDelete ? { canDelete: true } : {}),
      })),
    ...(node.reviews?.nodes ?? [])
      .filter((review) => review.state !== "PENDING" && !!review.submittedAt && review.body.trim().length > 0)
      .map((review) => ({
        id: review.id,
        author: review.author?.login ?? "ghost",
        ...(review.author?.avatarUrl ? { avatarUrl: review.author.avatarUrl } : {}),
        isBot: review.author?.__typename === "Bot",
        ...(REVIEW_ROLE[review.state] ? { role: REVIEW_ROLE[review.state] } : {}),
        body: review.body,
        created: Date.parse(review.submittedAt!),
        ...(review.lastEditedAt ? { edited: Date.parse(review.lastEditedAt) } : {}),
        url: review.url,
        ...(review.viewerCanUpdate ? { canEdit: true } : {}),
      })),
  ].sort((a, b) => a.created - b.created)

/** Where older comments and reviews start, for whichever of the two has more; undefined when nothing is older. */
const conversationCursors = (node: {
  comments?: ConversationPage<CommentNode>
  reviews?: ConversationPage<ReviewNode>
}): ConversationCursors | undefined => {
  const comments = node.comments?.pageInfo?.hasPreviousPage
    ? (node.comments.pageInfo.startCursor ?? undefined)
    : undefined
  const reviews = node.reviews?.pageInfo?.hasPreviousPage ? (node.reviews.pageInfo.startCursor ?? undefined) : undefined
  return comments || reviews ? { ...(comments ? { comments } : {}), ...(reviews ? { reviews } : {}) } : undefined
}

const OLDER_PAGES = 5

const OLDER_CONVERSATION_QUERY = `query($owner: String!, $name: String!, $number: Int!, $comments: String, $reviews: String, $withComments: Boolean!, $withReviews: Boolean!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 50, before: $comments) @include(if: $withComments) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${COMMENT_NODE_FIELDS} }
      }
      reviews(last: 50, before: $reviews) @include(if: $withReviews) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${REVIEW_NODE_FIELDS} }
      }
    }
  }
}`

/** The next older page of a pull request's comments and review summaries, before the given cursors. */
export async function olderConversation(
  repo: string,
  number: number,
  cursors: ConversationCursors,
): Promise<OlderConversation> {
  const [owner, name] = repo.split("/")
  if (!owner || !name || !Number.isInteger(number) || (!cursors.comments && !cursors.reviews))
    return { status: "error", message: "Invalid request" }
  const conversation: PrConversationComment[] = []
  let next: ConversationCursors | undefined = cursors
  // A page can hold only reviews without text (line comments live in threads), which show nothing; keep paging
  // until something shows or nothing older is left, within a few requests.
  for (let page = 0; next && conversation.length === 0 && page < OLDER_PAGES; page++) {
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${OLDER_CONVERSATION_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
      "-F",
      `withComments=${!!next.comments}`,
      "-F",
      `withReviews=${!!next.reviews}`,
      ...(next.comments ? ["-f", `comments=${next.comments}`] : []),
      ...(next.reviews ? ["-f", `reviews=${next.reviews}`] : []),
    ])
    if (output.code === "ENOENT") return { status: "missing" }
    if (output.code !== 0) {
      const message = `${output.stderr}\n${output.stdout}`.trim()
      return { status: LOGGED_OUT.test(message) ? "logged-out" : "error", message }
    }
    let pr: { comments?: ConversationPage<CommentNode>; reviews?: ConversationPage<ReviewNode> } | null | undefined
    try {
      pr = (
        JSON.parse(output.stdout) as {
          data?: {
            repository?: {
              pullRequest?: { comments?: ConversationPage<CommentNode>; reviews?: ConversationPage<ReviewNode> } | null
            } | null
          }
        }
      ).data?.repository?.pullRequest
    } catch {
      return { status: "error", message: "Unexpected response from GitHub CLI" }
    }
    if (!pr) return { status: "error", message: "Pull request not found" }
    conversation.push(...parseConversation(pr))
    next = conversationCursors(pr)
  }
  return {
    status: "ok",
    conversation: conversation.sort((a, b) => a.created - b.created),
    ...(next ? { more: next } : {}),
  }
}

const THREAD_COMMENT_FIELDS = `id
              databaseId
              author { login __typename avatarUrl(size: 40) ... on User { databaseId } }
              body
              diffHunk
              createdAt
              url
              viewerCanUpdate
              viewerCanDelete
              state`
// A review thread's first comment, which holds the code it's on, and its latest 50. Anything between waits for
// earlierThreadComments, so the last word is always known however long the thread grows.
const THREAD_LATEST = 50
const THREAD_COMMENTS = `head: comments(first: 1) { nodes { ${THREAD_COMMENT_FIELDS} } }
          comments(last: ${THREAD_LATEST}) { totalCount pageInfo { startCursor } nodes { ${THREAD_COMMENT_FIELDS} } }`

type ThreadCommentNode = {
  id: string
  databaseId: number
  author: (ActorNode & { databaseId?: number }) | null
  body: string
  diffHunk?: string
  createdAt: string
  url: string
  viewerCanUpdate?: boolean
  viewerCanDelete?: boolean
  state?: string
}

const toReviewComment = (comment: ThreadCommentNode): ReviewComment => ({
  id: comment.id,
  author: comment.author?.login ?? "ghost",
  ...(comment.author?.databaseId ? { authorId: comment.author.databaseId } : {}),
  ...(comment.author?.avatarUrl ? { avatarUrl: comment.author.avatarUrl } : {}),
  isBot: comment.author?.__typename === "Bot",
  body: comment.body,
  created: Date.parse(comment.createdAt),
  url: comment.url,
  ...(comment.viewerCanUpdate ? { canEdit: true } : {}),
  ...(comment.viewerCanDelete ? { canDelete: true } : {}),
  ...(comment.state === "PENDING" ? { pending: true } : {}),
})

const EARLIER_THREAD_QUERY = `query($id: ID!, $before: String!) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(last: ${THREAD_LATEST}, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${THREAD_COMMENT_FIELDS} }
      }
    }
  }
}`

/**
 * The page of a review thread's comments before `cursor`, oldest first, leaving out the thread's first comment, which
 * the thread always shows. `cursor` is absent once the page reaches it.
 */
export async function earlierThreadComments(threadId: string, cursor: string): Promise<EarlierThreadComments> {
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${EARLIER_THREAD_QUERY}`,
    "-f",
    `id=${threadId}`,
    "-f",
    `before=${cursor}`,
  ])
  if (output.code === "ENOENT") return { status: "missing", comments: [] }
  if (output.code !== 0) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    return { status: LOGGED_OUT.test(message) ? "logged-out" : "error", message, comments: [] }
  }
  type Page = { pageInfo?: { hasPreviousPage: boolean; startCursor: string | null }; nodes?: ThreadCommentNode[] }
  let page: Page | undefined
  try {
    page = (JSON.parse(output.stdout) as { data?: { node?: { comments?: Page } | null } }).data?.node?.comments
  } catch {
    return { status: "error", message: "Unexpected response from GitHub CLI", comments: [] }
  }
  if (!page?.nodes) return { status: "error", message: "Review thread not found", comments: [] }
  const more = !!page.pageInfo?.hasPreviousPage && !!page.pageInfo.startCursor
  return {
    status: "ok",
    comments: (more ? page.nodes : page.nodes.slice(1)).map(toReviewComment),
    ...(more ? { cursor: page.pageInfo!.startCursor! } : {}),
  }
}

const DETAILS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    viewerPermission
    mergeCommitAllowed
    squashMergeAllowed
    rebaseMergeAllowed
    viewerDefaultMergeMethod
    deleteBranchOnMerge
    pullRequest(number: $number) {
      isMergeQueueEnabled
      id
      number
      title
      url
      isDraft
      state
      createdAt
      updatedAt
      headRefName
      baseRefName
      isCrossRepository
      headRepositoryOwner { login }
      additions
      deletions
      changedFiles
      reviewDecision
      mergeable
      mergeStateStatus
      viewerDidAuthor
      viewerCanUpdateBranch
      viewerCanUpdate
      viewerCanClose
      viewerCanReopen
      viewerLatestReview { state }
      body
      headRefOid
      baseRefOid
      author { login __typename avatarUrl(size: 64) url ... on User { name } }
      ${REVIEWER_FIELDS}
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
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
              }
            }
          }
        }
      }
      ${CONVERSATION_FIELDS}
      reviewThreads(first: 100) {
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
      }
    }
  }
}`

type ActorNode = { login: string; __typename?: string; avatarUrl?: string } | null

type ThreadNode = {
  id: string
  isResolved: boolean
  isOutdated: boolean
  path: string
  line: number | null
  originalLine: number | null
  startLine: number | null
  originalStartLine: number | null
  diffSide: "LEFT" | "RIGHT" | null
  head: { nodes: ThreadCommentNode[] }
  comments: {
    totalCount: number
    pageInfo: { startCursor: string | null }
    nodes: ThreadCommentNode[]
  }
}

type CheckContextNode =
  | {
      __typename: "CheckRun"
      databaseId: number | null
      checkSuite: { workflowRun: { databaseId: number | null } | null } | null
      name: string
      status: string
      conclusion: string | null
      detailsUrl: string | null
      startedAt: string | null
      completedAt: string | null
    }
  | {
      __typename: "StatusContext"
      context: string
      state: string
      targetUrl: string | null
    }

const PASS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const CHECK_ORDER: Record<PrCheck["status"], number> = { fail: 0, cancelled: 1, pending: 2, pass: 3 }

const parseCheck = (node: CheckContextNode): PrCheck | undefined => {
  if (node.__typename === "CheckRun") {
    const status: PrCheck["status"] =
      node.status !== "COMPLETED"
        ? "pending"
        : node.conclusion && PASS_CONCLUSIONS.has(node.conclusion)
          ? "pass"
          : node.conclusion === "CANCELLED"
            ? "cancelled"
            : "fail"
    const start = node.startedAt ? Date.parse(node.startedAt) : Number.NaN
    const end = node.completedAt ? Date.parse(node.completedAt) : Number.NaN
    const duration =
      Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 1000)) : undefined
    // Only GitHub Actions check runs belong to a workflow run; for those the check run's ID is the job's ID.
    const runId = node.checkSuite?.workflowRun?.databaseId
    return {
      name: node.name,
      status,
      ...(node.detailsUrl ? { url: node.detailsUrl } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(runId && node.databaseId ? { runId, jobId: node.databaseId } : {}),
    }
  }
  if (node.__typename === "StatusContext") {
    const status: PrCheck["status"] =
      node.state === "SUCCESS" ? "pass" : node.state === "PENDING" || node.state === "EXPECTED" ? "pending" : "fail"
    return {
      name: node.context,
      status,
      ...(node.targetUrl ? { url: node.targetUrl } : {}),
    }
  }
  return undefined
}

const REVIEW_ROLE: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  COMMENTED: "Reviewed",
}

const BEHIND_QUERY = `query($owner: String!, $name: String!, $number: Int!, $head: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      baseRef { compare(headRef: $head) { behindBy } }
    }
  }
}`

// GitHub reports mergeStateStatus BEHIND only when nothing else blocks the merge and the repo requires up-to-date
// branches, so the count comes from comparing the base with the PR's own head ref, which also covers forks.
async function commitsBehindBase(owner: string, name: string, number: number): Promise<number | undefined> {
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${BEHIND_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
    "-f",
    `head=refs/pull/${number}/head`,
  ])
  if (output.code !== 0) return undefined
  try {
    const value = JSON.parse(output.stdout)?.data?.repository?.pullRequest?.baseRef?.compare?.behindBy
    return typeof value === "number" ? value : undefined
  } catch {
    return undefined
  }
}

const CODE_OWNERS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String, $first: Boolean!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef @include(if: $first) { name }
    codeowners @include(if: $first) { errors { kind line column } }
    pullRequest(number: $number) {
      baseRefName
      files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { path } }
      baseRef @include(if: $first) {
        refUpdateRule { requiresCodeOwnerReviews }
        rules(first: 100) {
          nodes {
            type
            parameters { ... on PullRequestParameters { requireCodeOwnerReview } }
            repositoryRuleset { enforcement }
          }
        }
        target {
          ... on Commit {
            github: file(path: ".github/CODEOWNERS") { object { ... on Blob { text isTruncated } } }
            root: file(path: "CODEOWNERS") { object { ... on Blob { text isTruncated } } }
            docs: file(path: "docs/CODEOWNERS") { object { ... on Blob { text isTruncated } } }
          }
        }
      }
    }
  }
}`

// Enough pages for all but the largest PRs; past that the reviewer list falls back to GitHub's own requests.
const MAX_FILE_PAGES = 10

// The base branch's CODEOWNERS, the PR's changed files, and whether code owner review is required. Fetched apart from
// the details so a failure here can't fail the whole panel. Only the first page carries CODEOWNERS and the rules; the
// rest page through the files. Undefined when the reply can't be read, or the files can't be listed in full while
// there is a CODEOWNERS to match them against.
export async function codeOwnersOf(owner: string, name: string, number: number): Promise<CodeOwnersInput | undefined> {
  let first: Omit<CodeOwnersInput, "files"> | undefined
  const files: string[] = []
  let after: string | undefined
  for (let page = 0; page < MAX_FILE_PAGES; page++) {
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${CODE_OWNERS_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
      "-F",
      `first=${page === 0}`,
      ...(after ? ["-f", `after=${after}`] : []),
    ])
    const reply = readCodeOwnersPage(output.stdout)
    if (!reply) return undefined
    if (page === 0) {
      first = {
        text: reply.text,
        ...(reply.required !== undefined ? { required: reply.required } : {}),
        ...(reply.errors ? { errors: reply.errors } : {}),
      }
      // Without CODEOWNERS the files aren't needed; whether code owner review is required still is.
      if (reply.text === null) return { ...first, files: [] }
    }
    files.push(...reply.files)
    if (!reply.next) return first && { ...first, files }
    after = reply.next
  }
  return first && { ...first, text: null, files: [] }
}

const teamNameCache = new Map<string, string>()
const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

// Display names for teams listed by slug, cached for the session. A team the token can't read keeps its slug.
async function withTeamNames(reviewers: PrReviewer[]): Promise<PrReviewer[]> {
  const missing = [
    ...new Set(
      reviewers.filter((r) => namedBySlug(r) && SLUG.test(r.slug!) && !teamNameCache.has(r.slug!)).map((r) => r.slug!),
    ),
  ]
  if (missing.length) {
    const byOrg = new Map<string, string[]>()
    for (const slug of missing) {
      const [org, team] = slug.split("/")
      byOrg.set(org, [...(byOrg.get(org) ?? []), team])
    }
    const parts = [...byOrg].map(
      ([org, teams], o) =>
        `o${o}: organization(login: "${org}") { ${teams.map((team, t) => `t${t}: team(slug: "${team}") { name }`).join(" ")} }`,
    )
    const output = await run("gh", ["api", "graphql", "-f", `query=query { ${parts.join(" ")} }`])
    let data: Record<string, any> = {}
    try {
      data = JSON.parse(output.stdout)?.data ?? {}
    } catch {}
    ;[...byOrg].forEach(([org, teams], o) =>
      teams.forEach((team, t) => {
        const slug = `${org}/${team}`
        teamNameCache.set(slug, data[`o${o}`]?.[`t${t}`]?.name ?? slug.split("/")[1])
      }),
    )
  }
  return renameTeams(reviewers, teamNameCache)
}

/** One pull request with its checks, reviewers, conversation, and review threads. */
export async function pullRequestDetails(repo: string, number: number): Promise<PullRequestDetails> {
  const [owner, name] = repo.split("/")
  if (!owner || !name || !Number.isInteger(number)) return { status: "error", message: "Invalid pull request" }
  const behindPromise = commitsBehindBase(owner, name, number)
  const codeOwnersPromise = codeOwnersOf(owner, name, number)
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${DETAILS_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ])
  if (output.code === "ENOENT") return { status: "missing" }
  if (output.code !== 0) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    // Also what GitHub says for an issue's number: issues and PRs share numbers.
    if (/Could not resolve to a PullRequest/i.test(message)) {
      return { status: "error", message: `No pull request #${number} in ${repo}` }
    }
    const loggedOut = LOGGED_OUT.test(message)
    return { status: loggedOut ? "logged-out" : "error", message }
  }
  let pr: Record<string, any> | null
  let repoNode: Record<string, any> = {}
  let viewer = ""
  try {
    const data = (
      JSON.parse(output.stdout) as {
        data?: {
          viewer?: { login?: string } | null
          repository?: (Record<string, any> & { pullRequest?: Record<string, any> | null }) | null
        }
      }
    ).data
    viewer = data?.viewer?.login ?? ""
    const repository = data?.repository
    repoNode = repository ?? {}
    pr = repository?.pullRequest ?? null
  } catch {
    return { status: "error", message: "Unexpected response from GitHub CLI" }
  }
  if (!pr) return { status: "error", message: "Pull request not found" }

  const prAuthor: string = pr.author?.login ?? "ghost"
  const authorNode = pr.author as (ActorNode & { url?: string; name?: string | null }) | null
  const authorProfile = {
    ...(authorNode?.name ? { name: authorNode.name } : {}),
    ...(authorNode?.avatarUrl ? { avatarUrl: authorNode.avatarUrl } : {}),
    ...(authorNode?.url ? { url: authorNode.url } : {}),
  }

  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup
  // Every check GitHub counts toward the commit's status, so the list and its counts agree with GitHub's. That includes
  // runs a newer run superseded, which can share names with the newer run's checks.
  const checkItems: PrCheck[] = ((rollup?.contexts?.nodes ?? []) as (CheckContextNode | null)[])
    .flatMap((node) => (node ? (parseCheck(node) ?? []) : []))
    .sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status] || a.name.localeCompare(b.name))

  const reviewers = await withTeamNames(parseReviewers(pr, await codeOwnersPromise))

  const conversation = parseConversation(pr)
  const conversationMore = conversationCursors(pr)
  const behindBy = await behindPromise

  const threads = (pr.reviewThreads.nodes as ThreadNode[]).map((thread) => {
    const head = thread.head.nodes[0]
    const latest = thread.comments.nodes
    const nodes = head && latest[0]?.id !== head.id ? [head, ...latest] : latest
    const hidden = thread.comments.totalCount - nodes.length
    const cursor = thread.comments.pageInfo.startCursor
    return {
      id: thread.id,
      replyTo: nodes[0]?.databaseId ?? 0,
      path: thread.path,
      line: thread.line ?? thread.originalLine ?? 0,
      ...(thread.line && thread.startLine && thread.startLine < thread.line ? { startLine: thread.startLine } : {}),
      ...(thread.originalLine ? { originalLine: thread.originalLine } : {}),
      ...(thread.originalLine && thread.originalStartLine && thread.originalStartLine < thread.originalLine
        ? { originalStartLine: thread.originalStartLine }
        : {}),
      ...(thread.diffSide === "LEFT" ? { leftSide: true } : {}),
      outdated: thread.isOutdated,
      resolved: thread.isResolved,
      diffHunk: nodes[0]?.diffHunk ?? "",
      comments: nodes.map(toReviewComment),
      ...(hidden > 0 && cursor ? { earlier: { count: hidden, cursor } } : {}),
    }
  })

  return {
    status: "ok",
    pr: {
      id: pr.id,
      repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: prAuthor,
      authorProfile,
      draft: pr.isDraft,
      state: pr.state,
      created: Date.parse(pr.createdAt),
      updated: Date.parse(pr.updatedAt),
      branch: pr.headRefName,
      localBranch: reviewBranchName(
        pr.headRefName,
        pr.isCrossRepository ? (pr.headRepositoryOwner?.login ?? pr.author?.login) : undefined,
      ),
      base: pr.baseRefName,
      additions: pr.additions,
      deletions: pr.deletions,
      files: pr.changedFiles,
      review: pr.reviewDecision ?? "",
      mergeable: pr.mergeable ?? "",
      mergeState: pr.mergeStateStatus ?? "",
      ...(behindBy !== undefined ? { behindBy } : {}),
      viewerIsAuthor: !!pr.viewerDidAuthor,
      canUpdateBranch: !!pr.viewerCanUpdateBranch,
      viewer,
      // viewerLatestReview counts a later comment-only review, which would hide an earlier approval.
      viewerReview:
        (viewer &&
          (
            pr.latestOpinionatedReviews?.nodes as { author?: { login?: string } | null; state: string }[] | undefined
          )?.find((review) => review.author?.login === viewer)?.state) ||
        (pr.viewerLatestReview?.state ?? ""),
      description: typeof pr.body === "string" ? pr.body : "",
      ...(pr.viewerCanUpdate ? { canEditDescription: true } : {}),
      ...(pr.viewerCanClose ? { canClose: true } : {}),
      ...(pr.viewerCanReopen ? { canReopen: true } : {}),
      headSha: typeof pr.headRefOid === "string" ? pr.headRefOid : "",
      ...(typeof pr.baseRefOid === "string" && pr.baseRefOid ? { baseSha: pr.baseRefOid } : {}),
      fork: !!pr.isCrossRepository,
      merge: {
        canMerge: ["ADMIN", "MAINTAIN", "WRITE"].includes(repoNode.viewerPermission),
        methods: [
          ...(repoNode.mergeCommitAllowed ? (["merge"] as const) : []),
          ...(repoNode.squashMergeAllowed ? (["squash"] as const) : []),
          ...(repoNode.rebaseMergeAllowed ? (["rebase"] as const) : []),
        ],
        defaultMethod: String(repoNode.viewerDefaultMergeMethod ?? "MERGE").toLowerCase(),
        deleteBranch: !!repoNode.deleteBranchOnMerge,
        queue: !!pr.isMergeQueueEnabled,
      },
      checks: rollup?.state ?? "",
      checkItems,
      reviewers,
      conversation,
      ...(conversationMore ? { conversationMore } : {}),
      threads,
    },
  }
}

const REPO_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

const RESOLVE_MUTATION = `mutation($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

const UNRESOLVE_MUTATION = `mutation($id: ID!) {
  unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

const READY_MUTATION = `mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`

const UPDATE_BRANCH_MUTATION = `mutation($id: ID!, $sha: GitObjectID!, $method: PullRequestBranchUpdateMethod!) {
  updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $sha, updateMethod: $method }) { pullRequest { id } }
}`

const ghResult = (output: Output, fallback: string): GitResult =>
  output.code === 0
    ? { ok: true, output: "" }
    : { ok: false, output: `${output.stderr}\n${output.stdout}`.trim() || fallback }

export async function resolveReviewThread(threadId: string, resolved: boolean): Promise<GitResult> {
  if (!threadId) return { ok: false, output: "Missing thread id" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION}`,
    "-f",
    `id=${threadId}`,
  ])
  return ghResult(output, "Couldn't update review thread")
}

export async function replyReviewThread(
  repo: string,
  number: number,
  replyTo: number,
  body: string,
): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || !Number.isInteger(replyTo) || replyTo <= 0)
    return { ok: false, output: "Invalid pull request thread" }
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Reply cannot be empty" }
  const output = await run("gh", [
    "api",
    `repos/${repo}/pulls/${number}/comments/${replyTo}/replies`,
    "-f",
    `body=${trimmed}`,
  ])
  return ghResult(output, "Couldn't post reply")
}

export async function markPullRequestReady(prId: string): Promise<GitResult> {
  if (!prId) return { ok: false, output: "Missing pull request id" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${READY_MUTATION}`, "-f", `id=${prId}`])
  return ghResult(output, "Couldn't mark pull request ready for review")
}

const COMMENT_BODY_QUERY = `query($id: ID!) {
  node(id: $id) {
    __typename
    ... on IssueComment { body }
    ... on PullRequestReview { body }
    ... on PullRequestReviewComment { body }
    ... on PullRequest { body }
  }
}`

const UPDATE_COMMENT_MUTATIONS: Record<string, string> = {
  IssueComment: `mutation($id: ID!, $body: String!) {
  updateIssueComment(input: { id: $id, body: $body }) { issueComment { id } }
}`,
  PullRequestReview: `mutation($id: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $id, body: $body }) { pullRequestReview { id } }
}`,
  PullRequestReviewComment: `mutation($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { pullRequestReviewComment { id } }
}`,
  PullRequest: `mutation($id: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $id, body: $body }) { pullRequest { id } }
}`,
}

/**
 * Checks or clears the `index`th task item in a comment, review summary, review thread comment or PR description.
 * `expected` is the body the user saw: if it changed on GitHub since, nothing is written, so a newer edit isn't
 * overwritten.
 */
const DELETE_COMMENT_MUTATIONS: Record<string, string> = {
  IssueComment: `mutation($id: ID!) {
  deleteIssueComment(input: { id: $id }) { clientMutationId }
}`,
  PullRequestReviewComment: `mutation($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }
}`,
}

const sameBody = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n")

async function readComment(id: string): Promise<{ type: string; body: string } | GitResult> {
  const fetched = await run("gh", ["api", "graphql", "-f", `query=${COMMENT_BODY_QUERY}`, "-f", `id=${id}`])
  if (fetched.code !== 0) return ghResult(fetched, "Couldn't read the comment")
  let node: { __typename?: string; body?: string } | undefined
  try {
    node = (JSON.parse(fetched.stdout) as { data?: { node?: { __typename?: string; body?: string } } }).data?.node
  } catch {}
  if (!node?.__typename || typeof node.body !== "string") return { ok: false, output: "Couldn't read the comment" }
  return { type: node.__typename, body: node.body }
}

export async function setCommentTask(input: {
  id: string
  index: number
  checked: boolean
  expected: string
}): Promise<GitResult> {
  const { id, index, checked, expected } = input
  if (!id || !Number.isInteger(index) || index < 0) return { ok: false, output: "Invalid checklist item" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = UPDATE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "Couldn't read the comment" }
  if (!sameBody(node.body, expected))
    return { ok: false, output: "The comment changed on GitHub. Refresh and try again." }
  const body = setTask(node.body, index, checked)
  if (body === undefined) return { ok: false, output: "Couldn't find that checklist item" }
  if (body === node.body) return { ok: true, output: "" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`, "-f", `body=${body}`])
  return ghResult(output, "Couldn't update the checklist")
}

/**
 * Replaces the text of a comment, review summary or review thread comment. `expected` is the body the user started
 * editing from: if it changed on GitHub since, nothing is written, so a newer edit isn't overwritten.
 */
export async function editComment(input: { id: string; body: string; expected: string }): Promise<GitResult> {
  const { id, expected } = input
  const body = input.body.trimEnd()
  if (!id) return { ok: false, output: "Missing comment id" }
  if (!body.trim()) return { ok: false, output: "Comment cannot be empty" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = node.type === "PullRequest" ? undefined : UPDATE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "This comment can't be edited" }
  if (!sameBody(node.body, expected))
    return { ok: false, output: "The comment changed on GitHub. Refresh and try again." }
  if (sameBody(node.body, body)) return { ok: true, output: "" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`, "-f", `body=${body}`])
  return ghResult(output, "Couldn't save the comment")
}

/** Deletes a conversation comment or review thread comment. Review summaries can't be deleted once submitted. */
export async function deleteComment(id: string): Promise<GitResult> {
  if (!id) return { ok: false, output: "Missing comment id" }
  const node = await readComment(id)
  if ("ok" in node) return node
  const mutation = DELETE_COMMENT_MUTATIONS[node.type]
  if (!mutation) return { ok: false, output: "This comment can't be deleted" }
  const output = await run("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${id}`])
  return ghResult(output, "Couldn't delete the comment")
}

const BRANCH_NAME = /^(?!-)(?!.*\.\.)[\w./-]+$/

/**
 * Commits a review suggestion on GitHub, as **Commit suggestion** does: lines `startLine`–`endLine` of the file on the
 * PR's branch become `replacement`. Nothing is written unless those lines still read `original`, the code the
 * suggestion was made on, so a suggestion never lands on code that has moved or changed.
 */
export async function commitSuggestion(input: {
  repo: string
  branch: string
  path: string
  startLine: number
  endLine: number
  original: string[]
  replacement: string[]
  message: string
}): Promise<GitResult> {
  const { repo, branch, path, startLine, endLine, original, replacement, message } = input
  if (
    !REPO_NAME.test(repo) ||
    !BRANCH_NAME.test(branch) ||
    !path ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    original.length !== endLine - startLine + 1 ||
    !message.trim()
  )
    return { ok: false, output: "Invalid suggestion" }
  const encoded = path.split("/").map(encodeURIComponent).join("/")
  const fetched = await run("gh", ["api", `repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(branch)}`])
  if (fetched.code !== 0) return ghResult(fetched, "Couldn't read the file on GitHub")
  let file: { type?: string; encoding?: string; content?: string; sha?: string } | undefined
  try {
    file = JSON.parse(fetched.stdout)
  } catch {}
  if (file?.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string" || !file.sha)
    return { ok: false, output: "GitHub didn't return the file's text, so the suggestion can't be committed there" }
  const text = Buffer.from(file.content, "base64").toString("utf8")
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(eol)
  const current = lines.slice(startLine - 1, endLine)
  if (current.length !== original.length || current.some((line, index) => line !== original[index]))
    return { ok: false, output: "The code changed since the suggestion was made, so it can't be committed as is" }
  const next = [...lines.slice(0, startLine - 1), ...replacement, ...lines.slice(endLine)].join(eol)
  const directory = await mkdtemp(join(tmpdir(), "loom-suggestion-"))
  const request = join(directory, "request.json")
  try {
    await writeFile(
      request,
      JSON.stringify({ message, content: Buffer.from(next, "utf8").toString("base64"), sha: file.sha, branch }),
    )
    const output = await run("gh", ["api", "-X", "PUT", `repos/${repo}/contents/${encoded}`, "--input", request])
    return ghResult(output, "Couldn't commit the suggestion")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** Brings the head branch up to date with its base on GitHub. GitHub refuses if the PR head moved past `sha`. */
export async function updatePullRequestBranch(input: {
  prId: string
  sha: string
  method: "merge" | "rebase"
}): Promise<GitResult> {
  const { prId, sha, method } = input
  if (!prId || !COMMIT_SHA.test(sha) || !["merge", "rebase"].includes(method))
    return { ok: false, output: "Invalid update request" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${UPDATE_BRANCH_MUTATION}`,
    "-f",
    `id=${prId}`,
    "-f",
    `sha=${sha}`,
    "-f",
    `method=${method.toUpperCase()}`,
  ])
  return ghResult(output, "Couldn't update branch")
}

const ACTIONS_ID = (id: unknown): id is number => Number.isSafeInteger(id) && (id as number) > 0

/**
 * Re-runs GitHub Actions work: one `job`, or each of `runs` (only their failed and cancelled jobs when `failed`).
 * GitHub refuses runs that are still in progress.
 */
export async function rerunChecks(input: {
  repo: string
  runs?: number[]
  job?: number
  failed?: boolean
}): Promise<GitResult> {
  const { repo, runs = [], job, failed } = input
  const valid =
    REPO_NAME.test(repo) &&
    (job === undefined ? runs.length > 0 && runs.every(ACTIONS_ID) : ACTIONS_ID(job) && runs.length === 0)
  if (!valid) return { ok: false, output: "Invalid re-run request" }
  if (job !== undefined)
    return ghResult(await run("gh", ["run", "rerun", "--job", String(job), "--repo", repo]), "Couldn't re-run job")
  const outputs = await Promise.all(
    [...new Set(runs)].map((id) =>
      run("gh", ["run", "rerun", String(id), ...(failed ? ["--failed"] : []), "--repo", repo]),
    ),
  )
  const errors = outputs
    .map((output) => ghResult(output, "Couldn't re-run workflow"))
    .flatMap((result) => (result.ok ? [] : [result.output]))
  return errors.length ? { ok: false, output: errors.join("\n") } : { ok: true, output: "" }
}

/** Closes or reopens the pull request; `comment` is posted first. Closing leaves the head branch in place. */
export async function setPullRequestState(
  repo: string,
  number: number,
  state: "closed" | "open",
  comment?: string,
): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const trimmed = comment?.trim()
  const output = await run("gh", [
    "pr",
    state === "closed" ? "close" : "reopen",
    String(number),
    "--repo",
    repo,
    ...(trimmed ? [`--comment=${trimmed}`] : []),
  ])
  return ghResult(output, state === "closed" ? "Couldn't close pull request" : "Couldn't reopen pull request")
}

/** Approves the pull request as the `gh` user, with no review comment. */
export async function approvePullRequest(repo: string, number: number): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const output = await run("gh", ["pr", "review", String(number), "--approve", "--repo", repo])
  return ghResult(output, "Couldn't approve pull request")
}

/**
 * Merges the pull request through the REST API. `sha` is the head commit the user saw: GitHub refuses the merge if
 * the PR moved since, so nothing unreviewed gets merged. `deleteBranch` then deletes the head branch on GitHub
 * (callers only offer it for branches in the same repo); local branches are never touched.
 */
export async function mergePullRequest(input: {
  repo: string
  number: number
  sha: string
  method: "merge" | "squash" | "rebase"
  title?: string
  branch?: string
  deleteBranch?: boolean
}): Promise<GitResult> {
  const { repo, number, sha, method } = input
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  if (!COMMIT_SHA.test(sha) || !["merge", "squash", "rebase"].includes(method))
    return { ok: false, output: "Invalid merge request" }
  const args = [
    "api",
    "-X",
    "PUT",
    `repos/${repo}/pulls/${number}/merge`,
    "-f",
    `merge_method=${method}`,
    "-f",
    `sha=${sha}`,
  ]
  const commit: string[] = []
  if (method !== "rebase" && input.title?.trim()) commit.push("-f", `commit_title=${input.title.trim()}`)
  const merged = await run("gh", [...args, ...commit])
  if (merged.code !== 0) {
    if (!/asynchronous merge endpoint/i.test(`${merged.stderr}\n${merged.stdout}`))
      return ghResult(merged, "Couldn't merge pull request")
    const result = await mergeAsync(repo, number, sha, method, commit)
    if (result) return result
  }
  if (input.deleteBranch && input.branch && /^(?!-)(?!.*\.\.)[\w./-]+$/.test(input.branch)) {
    const deleted = await run("gh", ["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${input.branch}`])
    // Something else (such as the repo's own auto-delete) already removed it, which is the outcome asked for.
    if (deleted.code !== 0 && !/Reference does not exist/i.test(`${deleted.stderr}\n${deleted.stdout}`))
      return {
        ok: true,
        output: `Merged, but the branch wasn't deleted: ${deleted.stderr.trim() || deleted.stdout.trim()}`,
      }
  }
  return { ok: true, output: "" }
}

const ASYNC_MERGE_POLL_MS = 1_000
const ASYNC_MERGE_WAIT_MS = 45_000

type AsyncMerge = { status?: string; details?: { message?: string; uuid?: string } }

const parseAsyncMerge = (stdout: string): AsyncMerge | undefined => {
  try {
    return JSON.parse(stdout) as AsyncMerge
  } catch {
    return undefined
  }
}

/**
 * Merges through the asynchronous endpoint, which GitHub requires for stacked PRs, and waits for the background merge
 * to finish. Returns undefined once the PR is merged; any other outcome is returned as the final result, so callers
 * must not delete the head branch then: deleting it before the merge lands would close the PR instead.
 */
async function mergeAsync(
  repo: string,
  number: number,
  sha: string,
  method: string,
  commit: string[],
): Promise<GitResult | undefined> {
  const started = await run("gh", [
    "api",
    "-X",
    "PUT",
    `repos/${repo}/pulls/${number}/merge-async`,
    "-f",
    `merge_method=${method}`,
    "-f",
    `sha=${sha}`,
    "-f",
    "merge_action=direct_merge",
    ...commit,
  ])
  let state = parseAsyncMerge(started.stdout)
  // A 409 means a merge for this PR is already pending; follow that one instead.
  if (started.code !== 0 && !state?.details?.uuid) return ghResult(started, "Couldn't merge pull request")
  const uuid = state?.details?.uuid
  const deadline = Date.now() + ASYNC_MERGE_WAIT_MS
  while (state?.status === "pending") {
    if (!uuid || Date.now() > deadline)
      return { ok: true, output: "GitHub is still merging in the background. Refresh in a moment to see the result." }
    await new Promise((resolve) => setTimeout(resolve, ASYNC_MERGE_POLL_MS))
    const polled = await run("gh", ["api", `repos/${repo}/pulls/${number}/merge-async/${uuid}`])
    if (polled.code !== 0) return ghResult(polled, "Couldn't check the merge result")
    state = parseAsyncMerge(polled.stdout)
  }
  if (state?.status === "merged") return undefined
  if (state?.status === "enqueued") return { ok: true, output: "Added to the merge queue." }
  return { ok: false, output: state?.details?.message || "Couldn't merge pull request" }
}

/** Submits a "changes requested" review as the `gh` user; GitHub requires the summary `body`. */
export async function requestChanges(repo: string, number: number, body: string): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Say what needs to change" }
  const output = await run("gh", [
    "pr",
    "review",
    String(number),
    "--request-changes",
    "--body",
    trimmed,
    "--repo",
    repo,
  ])
  return ghResult(output, "Couldn't request changes")
}

export async function commentPullRequest(repo: string, number: number, body: string): Promise<GitResult> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  const trimmed = body.trim()
  if (!trimmed) return { ok: false, output: "Comment cannot be empty" }
  const output = await run("gh", ["api", `repos/${repo}/issues/${number}/comments`, "-f", `body=${trimmed}`])
  return ghResult(output, "Couldn't post comment")
}

const COMMIT_SHA = /^[0-9a-f]{40}$/

/**
 * Posts a single review comment on lines of a PR's diff at `commitId`. `line` is a new-file line on the RIGHT side or
 * an old-file line on the LEFT; `startLine` makes it a range. GitHub refuses lines outside its diff sections.
 */
export async function commentPullRequestLines(input: {
  repo: string
  number: number
  commitId: string
  path: string
  line: number
  side: "LEFT" | "RIGHT"
  startLine?: number
  startSide?: "LEFT" | "RIGHT"
  body: string
}): Promise<GitResult & { url?: string }> {
  const { repo, number, commitId, path, line, side, startLine, startSide } = input
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request" }
  if (!COMMIT_SHA.test(commitId) || !path || !Number.isInteger(line) || line <= 0)
    return { ok: false, output: "Invalid comment position" }
  const body = input.body.trim()
  if (!body) return { ok: false, output: "Comment cannot be empty" }
  const args = [
    "api",
    `repos/${repo}/pulls/${number}/comments`,
    "-f",
    `body=${body}`,
    "-f",
    `commit_id=${commitId}`,
    "-f",
    `path=${path}`,
    "-F",
    `line=${line}`,
    "-f",
    `side=${side}`,
  ]
  if (startLine !== undefined && Number.isInteger(startLine) && startLine > 0 && startLine !== line) {
    args.push("-F", `start_line=${startLine}`, "-f", `start_side=${startSide ?? side}`)
  }
  const output = await run("gh", args)
  if (output.code !== 0) return ghResult(output, "Couldn't post comment")
  try {
    const url = (JSON.parse(output.stdout) as { html_url?: string }).html_url
    return { ok: true, output: "", ...(url ? { url } : {}) }
  } catch {
    return { ok: true, output: "" }
  }
}

const VIEWED_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        nodes { path viewerViewedState }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`
// GitHub lists at most 3,000 files for a pull request.
const MAX_VIEWED_PAGES = 30
type ViewedState = "VIEWED" | "UNVIEWED" | "DISMISSED"

/**
 * The `gh` user's viewed state of every file in a pull request, by path: VIEWED, UNVIEWED, or DISMISSED (viewed, then
 * changed by a later push, which is how GitHub un-marks a file). Pages through GitHub's 100-file pages in one call.
 */
export async function pullRequestViewedFiles(
  repo: string,
  number: number,
): Promise<{ ok: boolean; output: string; files: Record<string, ViewedState> }> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request", files: {} }
  const [owner, name] = repo.split("/")
  const files: Record<string, ViewedState> = {}
  let after: string | undefined
  for (let page = 0; page < MAX_VIEWED_PAGES; page++) {
    const args = ["api", "graphql", "-f", `query=${VIEWED_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`]
    args.push("-F", `number=${number}`)
    if (after) args.push("-f", `after=${after}`)
    const output = await run("gh", args)
    if (output.code !== 0) return { ...ghResult(output, "Couldn't load viewed files"), files }
    type Page = {
      nodes: { path: string; viewerViewedState: ViewedState }[]
      pageInfo: { hasNextPage: boolean; endCursor: string | null }
    }
    const parsed = parseOutput<{ data?: { repository?: { pullRequest?: { files?: Page } } } }>(output.stdout)
    if (!parsed) return { ok: false, output: UNEXPECTED_OUTPUT, files }
    const result = parsed.data?.repository?.pullRequest?.files
    if (!result) break
    for (const node of result.nodes) files[node.path] = node.viewerViewedState
    if (!result.pageInfo.hasNextPage || !result.pageInfo.endCursor) break
    after = result.pageInfo.endCursor
  }
  return { ok: true, output: "", files }
}

type RestPrFile = {
  filename: string
  previous_filename?: string
  status: string
  additions: number
  deletions: number
  patch?: string
}
const PR_FILE_STATUS: Record<string, PrFilePatch["status"]> = {
  added: "A",
  removed: "D",
  renamed: "R",
  copied: "C",
}
const MAX_PR_FILE_PAGES = 30

// GitHub caps each file's patch, but a page of 100 large ones can still run to tens of megabytes.
const PR_FILES_BUFFER = 64 * 1024 * 1024

const prHeadSha = async (repo: string, number: number): Promise<{ sha: string } | { error: Output }> => {
  const output = await run("gh", ["api", `repos/${repo}/pulls/${number}`, "--jq", ".head.sha"])
  const sha = output.stdout.trim()
  return output.code === 0 && COMMIT_SHA.test(sha) ? { sha } : { error: output }
}

/**
 * A pull request's changed files with GitHub's own patches, for showing it without a local clone. GitHub leaves out
 * the patch of binary and very large files, and lists at most 3,000 files. `headSha` is the commit the patches are
 * of; the list is read again if the PR moved on while it was being paged through.
 */
export async function pullRequestFilePatches(repo: string, number: number): Promise<PrFilePatches> {
  if (!REPO_NAME.test(repo) || !Number.isInteger(number) || number <= 0)
    return { ok: false, output: "Invalid pull request", files: [], truncated: false }
  let failure = ""
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await prHeadSha(repo, number)
    if ("error" in read) {
      // `gh` can exit 0 without a commit id, such as when GitHub answers with something other than the PR.
      const output =
        read.error.code === 0 ? UNEXPECTED_OUTPUT : ghResult(read.error, "Couldn't read the pull request").output
      return { ok: false, output, files: [], truncated: false }
    }
    const before = read.sha
    const files: PrFilePatch[] = []
    let truncated = true
    let failed: Output | undefined
    for (let page = 1; page <= MAX_PR_FILE_PAGES; page++) {
      const output = await run(
        "gh",
        ["api", `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`],
        PR_FILES_BUFFER,
      )
      if (output.code !== 0) {
        failed = output
        break
      }
      const items = parseOutput<RestPrFile[]>(output.stdout)
      if (!Array.isArray(items)) {
        failed = { code: 1, stdout: "", stderr: UNEXPECTED_OUTPUT }
        break
      }
      for (const item of items) {
        files.push({
          path: item.filename,
          ...(item.previous_filename && item.previous_filename !== item.filename
            ? { oldPath: item.previous_filename }
            : {}),
          status: PR_FILE_STATUS[item.status] ?? "M",
          added: item.additions,
          deleted: item.deletions,
          ...(item.patch !== undefined ? { patch: item.patch } : {}),
        })
      }
      if (items.length < 100) {
        truncated = false
        break
      }
    }
    if (failed) return { ...ghResult(failed, "Couldn't load the pull request's files"), files: [], truncated: false }
    const after = await prHeadSha(repo, number)
    if ("sha" in after && after.sha === before) return { ok: true, output: "", headSha: before, files, truncated }
    failure = "The pull request changed while its files were loading"
  }
  return { ok: false, output: failure, files: [], truncated: false }
}

const MARK_VIEWED = `mutation($id: ID!, $path: String!) {
  markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`
const UNMARK_VIEWED = `mutation($id: ID!, $path: String!) {
  unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`

/** Marks or unmarks one file of a pull request as viewed for the `gh` user. */
export async function setFileViewed(prId: string, path: string, viewed: boolean): Promise<GitResult> {
  if (!prId || !path) return { ok: false, output: "Missing pull request or path" }
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${viewed ? MARK_VIEWED : UNMARK_VIEWED}`,
    "-f",
    `id=${prId}`,
    "-f",
    `path=${path}`,
  ])
  return ghResult(output, viewed ? "Couldn't mark the file as viewed" : "Couldn't unmark the file")
}

type BranchPrNode = {
  number: number
  title: string
  url: string
  state: "OPEN" | "MERGED" | "CLOSED"
  isDraft: boolean
  updatedAt: string
  baseRefName: string
  id?: string
  headRefOid?: string
  baseRefOid?: string
  reviewDecision?: string | null
  mergeStateStatus?: string | null
  commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: string } | null } }[] }
  reviewThreads?: { nodes?: { isResolved?: boolean }[] }
  latestOpinionatedReviews?: { nodes?: { state?: string }[] }
  comments?: { nodes?: { author?: { login?: string } | null; createdAt?: string }[] }
  reviews?: {
    nodes?: { author?: { login?: string } | null; state?: string; submittedAt?: string | null; body?: string }[]
  }
  headRepositoryOwner?: { login?: string } | null
  viewerDidAuthor?: boolean
}

// Enough to tell whether someone else commented since the PR panel last loaded; the panel counts exactly. Issue
// comments can't be empty, so only reviews need their body to skip the ones the panel doesn't show.
const BRANCH_PR_COMMENT_FIELDS =
  "comments(last: 5) { nodes { author { login } createdAt } } reviews(last: 5) { nodes { author { login } state submittedAt body } }"
const BRANCH_PR_FIELDS = `id number title url state isDraft viewerDidAuthor updatedAt baseRefName headRefOid baseRefOid reviewDecision mergeStateStatus commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } reviewThreads(first: 100) { nodes { isResolved } } latestOpinionatedReviews(first: 50) { nodes { state } } ${BRANCH_PR_COMMENT_FIELDS}`

const sameOwner = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/**
 * Where a local branch's PR lives on GitHub when its name alone can't find it: the PR ref or fork's branch it tracks
 * (`gh pr checkout` sets either up for a PR from a fork). Undefined for a branch without an upstream, tracking a local
 * branch, or tracking any of origin's branches: a branch started from another one tracks it, and its PR isn't this one's.
 */
type BranchUpstream = { pull: number } | { head: string; owner: string }
const branchUpstream = async (
  directory: string,
  branch: string,
  originOwner: string,
): Promise<BranchUpstream | undefined> => {
  const output = await run("git", ["-C", directory, "config", "--get-regexp", "^(branch|remote)\\."])
  if (output.code !== 0) return undefined
  const config = new Map<string, string>()
  for (const line of output.stdout.split("\n")) {
    const space = line.indexOf(" ")
    if (space > 0) config.set(line.slice(0, space), line.slice(space + 1).trim())
  }
  const merge = config.get(`branch.${branch}.merge`)
  if (!merge) return undefined
  const pull = /^refs\/pull\/(\d+)\/head$/.exec(merge)
  if (pull) return { pull: Number(pull[1]) }
  if (!merge.startsWith("refs/heads/")) return undefined
  const head = merge.slice("refs/heads/".length)
  const remote = config.get(`branch.${branch}.remote`)
  if (!remote) return undefined
  const owner = githubRepo(config.get(`remote.${remote}.url`) ?? remote)?.split("/")[0]
  if (!owner || sameOwner(owner, originOwner)) return undefined
  return { head, owner }
}

// A tracked PR ref whose PR no longer resolves fails the whole query, though every other field still answered.
const onlyMissingTrackedPrs = (stdout: string) => {
  try {
    const body = JSON.parse(stdout) as { data?: unknown; errors?: { type?: string; path?: unknown[] }[] }
    return (
      !!body.data &&
      !!body.errors?.length &&
      body.errors.every(
        (error) =>
          error.type === "NOT_FOUND" &&
          error.path?.length === 2 &&
          typeof error.path[1] === "string" &&
          /^u\d+$/.test(error.path[1]),
      )
    )
  } catch {
    return false
  }
}

const othersCommentedAt = (node: BranchPrNode, viewer: string) => {
  const others = (author?: { login?: string } | null) => !viewer || author?.login !== viewer
  const times = [
    ...(node.comments?.nodes ?? []).filter((comment) => others(comment.author)).map((comment) => comment.createdAt),
    ...(node.reviews?.nodes ?? [])
      .filter((review) => others(review.author) && review.state !== "PENDING" && !!review.body?.trim())
      .map((review) => review.submittedAt),
  ]
    .map((time) => (time ? Date.parse(time) : NaN))
    .filter((time) => !Number.isNaN(time))
  return times.length > 0 ? Math.max(...times) : undefined
}

/**
 * Open, draft or merged pull requests matching each folder's checked-out branch, batched into one GraphQL call.
 * Default branches and closed PRs are ignored; an open PR takes precedence over an older merged PR on the same branch.
 */
export async function branchPullRequests(
  folders: readonly { directory: string; branch: string }[],
): Promise<BranchPullRequests> {
  const byRepo = new Map<string, Map<string, string[]>>()
  for (const item of folders) {
    if (!item.branch) continue
    const repo = await repoOf(item.directory)
    if (!repo) continue
    let branches = byRepo.get(repo)
    if (!branches) {
      branches = new Map()
      byRepo.set(repo, branches)
    }
    const dirs = branches.get(item.branch)
    if (dirs) dirs.push(item.directory)
    else branches.set(item.branch, [item.directory])
  }
  if (byRepo.size === 0) return { status: "ok", prs: {} }

  const repoEntries = [...byRepo.entries()]
  const blocks: string[] = []
  const meta: {
    alias: string
    repo: string
    branches: {
      alias: string
      branch: string
      directories: string[]
      upstream?: { alias: string; source: BranchUpstream }
    }[]
  }[] = []

  for (let i = 0; i < repoEntries.length; i++) {
    const [repo, branchMap] = repoEntries[i]
    const [owner, name] = repo.split("/")
    if (!owner || !name) continue
    const alias = `r${i}`
    const branchEntries: (typeof meta)[number]["branches"] = []
    const fields: string[] = ["defaultBranchRef { name }"]
    let j = 0
    for (const [branch, directories] of branchMap) {
      const index = j++
      const bAlias = `b${index}`
      fields.push(
        `${bAlias}: pullRequests(headRefName: ${JSON.stringify(branch)}, states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 5) { nodes { ${BRANCH_PR_FIELDS} } }`,
      )
      const source = await branchUpstream(directories[0]!, branch, owner)
      const upstream = source ? { alias: `u${index}`, source } : undefined
      if (upstream) {
        fields.push(
          "pull" in upstream.source
            ? `${upstream.alias}: pullRequest(number: ${upstream.source.pull}) { ${BRANCH_PR_FIELDS} }`
            : `${upstream.alias}: pullRequests(headRefName: ${JSON.stringify(upstream.source.head)}, states: [OPEN, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }, first: 10) { nodes { ${BRANCH_PR_FIELDS} headRepositoryOwner { login } } }`,
        )
      }
      branchEntries.push({ alias: bAlias, branch, directories, ...(upstream ? { upstream } : {}) })
    }
    blocks.push(
      `${alias}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields.join(" ")} }`,
    )
    meta.push({ alias, repo, branches: branchEntries })
  }
  if (blocks.length === 0) return { status: "ok", prs: {} }

  const query = `query { viewer { login } ${blocks.join(" ")} }`
  const output = await run("gh", ["api", "graphql", "-f", `query=${query}`])
  if (output.code === "ENOENT") return { status: "missing", prs: {} }
  if (output.code !== 0 && !onlyMissingTrackedPrs(output.stdout)) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    const loggedOut = LOGGED_OUT.test(message)
    return { status: loggedOut ? "logged-out" : "error", prs: {} }
  }

  const parsed = parseOutput<{ data?: Record<string, Record<string, any> | null> }>(output.stdout)
  if (!parsed) return { status: "error", prs: {} }
  const data = parsed.data ?? {}
  const viewer = (data.viewer?.login as string | undefined) ?? ""
  const prs: Record<string, BranchPullRequest> = {}
  const turns: { pr: BranchPullRequest; stamp: string; byOthers: boolean }[] = []
  for (const entry of meta) {
    const repoData = data[entry.alias]
    if (!repoData) continue
    const defaultBranch = repoData.defaultBranchRef?.name as string | undefined
    const usable = (list: readonly (Partial<BranchPrNode> | null | undefined)[]) =>
      list.filter(
        (node): node is BranchPrNode =>
          typeof node?.number === "number" && (node.state === "OPEN" || node.state === "MERGED"),
      )
    for (const item of entry.branches) {
      if (defaultBranch && item.branch === defaultBranch) continue
      const named = usable((repoData[item.alias]?.nodes ?? []) as Partial<BranchPrNode>[])
      const source = item.upstream?.source
      const upstreamData = item.upstream ? repoData[item.upstream.alias] : undefined
      const tracked = !source
        ? []
        : "pull" in source
          ? usable([upstreamData as Partial<BranchPrNode> | null])
          : usable((upstreamData?.nodes ?? []) as Partial<BranchPrNode>[]).filter((node) =>
              sameOwner(node.headRepositoryOwner?.login, source.owner),
            )
      // A fork's branch or a PR ref only comes from checking out someone else's PR, so it's the better answer.
      const nodes = tracked.length > 0 ? tracked : named
      if (nodes.length === 0) continue
      nodes.sort((a, b) => {
        const rank = (node: BranchPrNode) => (node.state === "OPEN" ? 0 : 1)
        return rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      })
      const best = nodes[0]
      const commented = othersCommentedAt(best, viewer)
      const byOthers = best.viewerDidAuthor === false
      const unresolved = best.reviewThreads?.nodes?.filter((thread) => thread.isResolved === false).length
      const pr: BranchPullRequest = {
        repo: entry.repo,
        branch: item.branch,
        base: best.baseRefName ?? "",
        number: best.number,
        title: best.title,
        url: best.url,
        state: best.state === "MERGED" ? "merged" : best.isDraft ? "draft" : "open",
        ...(best.id ? { id: best.id } : {}),
        ...(best.headRefOid ? { headSha: best.headRefOid } : {}),
        ...(best.baseRefOid ? { baseSha: best.baseRefOid } : {}),
        ...(best.reviewDecision ? { review: best.reviewDecision } : {}),
        ...(best.mergeStateStatus ? { mergeState: best.mergeStateStatus } : {}),
        ...(best.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state
          ? { checks: best.commits.nodes[0].commit.statusCheckRollup.state }
          : {}),
        ...(unresolved === 0 ? { waiting: 0 } : {}),
        ...(best.latestOpinionatedReviews?.nodes
          ? {
              approvals: best.latestOpinionatedReviews.nodes.filter((review) => review.state === "APPROVED").length,
            }
          : {}),
        ...(commented ? { othersCommentedAt: commented } : {}),
        ...(byOthers ? { byOthers: true } : {}),
      }
      if (unresolved && pr.state === "open")
        turns.push({ pr, stamp: turnStamp(viewer, Date.parse(best.updatedAt), unresolved), byOthers })
      for (const directory of item.directories) prs[directory] = pr
    }
  }
  await addWaiting(turns)
  return { status: "ok", prs }
}

// Whose turn each open thread is takes every thread's comments, which costs far more of GitHub's hourly GraphQL budget
// than the rest of the sidebar's query, so it's looked up separately, only for PRs with open threads, and again only
// once the PR changes or the count grows old.
const threadTurns = new Map<string, { stamp: string; at: number; waiting: number }>()
const THREAD_TURNS_MAX_AGE_MS = 5 * 60_000
const THREAD_TURNS_KEPT = 200
const turnStamp = (viewer: string, updated: number, unresolved: number) => `${viewer}|${updated}|${unresolved}`

/** Sets `waiting` on the `gh` user's own PRs, as the sidebar does. */
const addOwnWaiting = async (prs: PullRequest[], viewer: string) => {
  for (const pr of prs) if (pr.unresolved === 0) pr.waiting = 0
  await addWaiting(
    prs
      .filter((pr) => pr.unresolved > 0 && !pr.draft)
      .map((pr) => ({ pr, stamp: turnStamp(viewer, pr.updated, pr.unresolved), byOthers: false })),
  )
}

/**
 * Sets `waiting` on each PR with open review threads. `stamp` changes whenever the PR or the `gh` user does. A failed
 * lookup keeps the last count, even from before the PR last changed, and leaves a PR never counted without one.
 */
async function addWaiting(
  items: readonly { pr: { repo: string; number: number; waiting?: number }; stamp: string; byOthers: boolean }[],
) {
  const now = Date.now()
  const keyOf = (pr: { repo: string; number: number }) => `${pr.repo.toLowerCase()}#${pr.number}`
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
  while (threadTurns.size > THREAD_TURNS_KEPT) threadTurns.delete(threadTurns.keys().next().value!)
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
      type Node = TurnComment & { id?: string }
      type Threads = { nodes?: { isResolved?: boolean; head?: { nodes?: Node[] }; comments?: { nodes?: Node[] } }[] }
      let data: Record<string, { pullRequest?: { reviewThreads?: Threads } | null } | null> | undefined
      try {
        data = (JSON.parse(output.stdout) as { data?: typeof data }).data
      } catch {
        return
      }
      batch.forEach(({ pr, byOthers }, i) => {
        const threads = data?.[`p${i}`]?.pullRequest?.reviewThreads?.nodes
        if (!threads) return
        // The same comments the PR panel reads: the first one, then the latest page.
        const waiting = threads.filter((thread) => {
          const head = thread.head?.nodes?.[0]
          const latest = thread.comments?.nodes ?? []
          const nodes = head && latest[0]?.id !== head.id ? [head, ...latest] : latest
          return waitingForViewer({ resolved: thread.isResolved !== false, comments: turnsOf(nodes) }, !byOthers)
        }).length
        counts.set(`${pr.repo}#${pr.number}`, waiting)
      })
    }),
  )
  return counts
}

const REVIEW_PR_FIELDS = `id number title url isDraft state updatedAt headRefName baseRefName isCrossRepository
  author { login } repository { nameWithOwner } headRepositoryOwner { login }`
const REVIEW_SEARCH_QUERY = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) { nodes { ... on PullRequest { ${REVIEW_PR_FIELDS} } } }
}`
const REVIEW_NUMBER_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${REVIEW_PR_FIELDS} } }
}`
const MAX_REVIEW_RESULTS = 30
const PR_URL = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i

type ReviewPrNode = {
  id: string
  number: number
  title: string
  url: string
  isDraft: boolean
  state: "OPEN" | "MERGED" | "CLOSED"
  updatedAt: string
  headRefName: string
  baseRefName: string
  isCrossRepository: boolean
  author: { login: string } | null
  repository: { nameWithOwner: string }
  headRepositoryOwner: { login: string } | null
}

const toReviewItem = (node: ReviewPrNode): ReviewPrItem => ({
  repo: node.repository.nameWithOwner,
  number: node.number,
  title: node.title,
  url: node.url,
  branch: node.headRefName,
  base: node.baseRefName,
  author: node.author?.login ?? "",
  draft: node.isDraft,
  state: node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : "open",
  fork: node.isCrossRepository,
  updated: Date.parse(node.updatedAt),
  ...(node.id ? { id: node.id } : {}),
})

const ghFailure = (output: Output): ReviewPrSearch => {
  if (output.code === "ENOENT") return { status: "missing", items: [] }
  const message = `${output.stderr}\n${output.stdout}`.trim()
  const loggedOut = LOGGED_OUT.test(message)
  return { status: loggedOut ? "logged-out" : "error", message, items: [] }
}

/**
 * Pull requests in the GitHub repo behind `directory` for Review PR. An empty query lists recently updated open PRs
 * that aren't drafts; a number (`123`, `#123`) or a PR URL looks that PR up directly, in any state; other text searches
 * the same PRs.
 */
export async function searchReviewPullRequests(directory: string, query: string): Promise<ReviewPrSearch> {
  const repo = await repoOf(directory)
  if (!repo) return { status: "no-repo", items: [] }
  const text = query.trim()
  const url = PR_URL.exec(text)
  if (url && `${url[1]}/${url[2]}`.toLowerCase() !== repo.toLowerCase()) {
    return { status: "mismatch", repo, message: `${url[1]}/${url[2]}`, items: [] }
  }
  const number = url ? Number(url[3]) : /^#?(\d+)$/.test(text) ? Number(text.replace("#", "")) : undefined
  if (number !== undefined) {
    const [owner, name] = repo.split("/")
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${REVIEW_NUMBER_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ])
    // A number that isn't a PR comes back as a GraphQL error; it simply matches nothing.
    if (output.code !== 0 && !/Could not resolve to a PullRequest/i.test(`${output.stderr}${output.stdout}`)) {
      return { ...ghFailure(output), repo }
    }
    const parsed = parseOutput<{ data?: { repository?: { pullRequest?: ReviewPrNode | null } } }>(output.stdout || "{}")
    if (!parsed) return { status: "error", message: UNEXPECTED_OUTPUT, repo, items: [] }
    const node = parsed.data?.repository?.pullRequest
    return { status: "ok", repo, items: node ? [toReviewItem(node)] : [] }
  }
  // Drafts aren't ready for review, so they're left out unless the text asks for them with its own `draft:`.
  const drafts = /(^|\s)-?draft:/i.test(text) ? undefined : "draft:false"
  const search = ["is:pr", "is:open", drafts, `repo:${repo}`, "sort:updated-desc", text].filter(Boolean).join(" ")
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${REVIEW_SEARCH_QUERY}`,
    "-f",
    `q=${search}`,
    "-F",
    `n=${MAX_REVIEW_RESULTS}`,
  ])
  if (output.code !== 0) return { ...ghFailure(output), repo }
  const nodes = parseOutput<{ data?: { search?: { nodes?: Partial<ReviewPrNode>[] } } }>(output.stdout)?.data?.search
    ?.nodes
  if (!nodes) return { status: "error", message: UNEXPECTED_OUTPUT, repo, items: [] }
  return {
    status: "ok",
    repo,
    // Search qualifiers in the text (`repo:`, `org:`) could widen the search past this repo.
    items: nodes
      .filter((node): node is ReviewPrNode => typeof node.number === "number")
      .map(toReviewItem)
      .filter((item) => item.repo.toLowerCase() === repo.toLowerCase()),
  }
}

/** The head and base branches of one PR, for checking it out to review. */
export async function reviewPullRequest(repo: string, number: number) {
  const [owner, name] = repo.split("/")
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${REVIEW_NUMBER_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ])
  if (output.code !== 0) {
    const failure = ghFailure(output)
    const fallback =
      failure.status === "missing"
        ? "GitHub CLI (gh) isn't installed."
        : `Couldn't look up pull request #${number} in ${repo}.`
    return { ok: false as const, message: failure.message || fallback }
  }
  const parsed = parseOutput<{ data?: { repository?: { pullRequest?: ReviewPrNode | null } } }>(output.stdout)
  if (!parsed) return { ok: false as const, message: UNEXPECTED_OUTPUT }
  const node = parsed.data?.repository?.pullRequest
  return node
    ? {
        ok: true as const,
        pr: toReviewItem(node),
        headOwner: node.isCrossRepository ? (node.headRepositoryOwner?.login ?? node.author?.login) : undefined,
      }
    : { ok: false as const, message: `Pull request #${number} not found in ${repo}` }
}
