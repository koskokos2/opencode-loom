import { readCodeOwnersPage } from "../codeowners"
import { type CodeOwnersInput, namedBySlug, parseReviewers, renameTeams, REVIEWER_FIELDS } from "../reviewers"
import type { PrCheck, PrReviewer, PullRequestDetails } from "../rpc/github-types"
import {
  type ActorNode,
  CONVERSATION_FIELDS,
  conversationCursors,
  parseConversation,
  THREAD_COMMENTS,
  type ThreadCommentNode,
  toReviewComment,
} from "./conversation"
import { LOGGED_OUT, run } from "./gh"
import { reviewBranchName } from "./repos"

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
    } catch {
      // Unreadable output leaves every team unresolved, as if GitHub returned none.
    }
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
