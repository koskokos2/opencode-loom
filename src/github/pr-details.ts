import { Schema } from "effect"
import { readCodeOwnersPage } from "../codeowners"
import { decode, decodeJson } from "../decode"
import { type CodeOwnersInput, namedBySlug, parseReviewers, renameTeams, REVIEWER_FIELDS } from "../reviewers"
import type { PrCheck, PrReviewer, PullRequestDetails } from "../rpc/github-types"
import {
  CONVERSATION_FIELDS,
  conversationCursors,
  conversationFields,
  parseConversation,
  THREAD_COMMENTS,
  ThreadCommentNode,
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
      isInMergeQueue
      autoMergeRequest { enabledAt }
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

const NullableString = Schema.optional(Schema.NullOr(Schema.String))
const NullableNumber = Schema.NullOr(Schema.Number)
const Flag = Schema.optional(Schema.Boolean)
const ThreadNode = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: NullableNumber,
  originalLine: NullableNumber,
  startLine: NullableNumber,
  originalStartLine: NullableNumber,
  diffSide: NullableString,
  head: Schema.Struct({ nodes: Schema.Array(ThreadCommentNode) }),
  comments: Schema.Struct({
    totalCount: Schema.Number,
    pageInfo: Schema.Struct({ startCursor: Schema.NullOr(Schema.String) }),
    nodes: Schema.Array(ThreadCommentNode),
  }),
})

const CheckContextNode = Schema.Union([
  Schema.Struct({
    __typename: Schema.Literal("CheckRun"),
    databaseId: NullableNumber,
    checkSuite: Schema.NullOr(
      Schema.Struct({ workflowRun: Schema.NullOr(Schema.Struct({ databaseId: NullableNumber })) }),
    ),
    name: Schema.String,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    detailsUrl: Schema.NullOr(Schema.String),
    startedAt: Schema.NullOr(Schema.String),
    completedAt: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    __typename: Schema.Literal("StatusContext"),
    context: Schema.String,
    state: Schema.String,
    targetUrl: Schema.NullOr(Schema.String),
  }),
])
type CheckContextNode = typeof CheckContextNode.Type

const PrNode = Schema.Struct({
  id: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  isDraft: Schema.Boolean,
  state: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  isCrossRepository: Flag,
  headRepositoryOwner: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.String }))),
  author: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        login: Schema.String,
        avatarUrl: Schema.optional(Schema.String),
        url: Schema.optional(Schema.String),
        name: NullableString,
      }),
    ),
  ),
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  reviewDecision: NullableString,
  mergeable: NullableString,
  mergeStateStatus: NullableString,
  isMergeQueueEnabled: Flag,
  isInMergeQueue: Flag,
  autoMergeRequest: Schema.optional(Schema.NullOr(Schema.Unknown)),
  viewerDidAuthor: Flag,
  viewerCanUpdateBranch: Flag,
  viewerCanUpdate: Flag,
  viewerCanClose: Flag,
  viewerCanReopen: Flag,
  viewerLatestReview: Schema.optional(Schema.NullOr(Schema.Struct({ state: Schema.String }))),
  latestOpinionatedReviews: Schema.optional(
    Schema.Struct({
      nodes: Schema.optional(
        Schema.Array(
          Schema.Struct({
            author: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.optional(Schema.String) }))),
            state: Schema.String,
          }),
        ),
      ),
    }),
  ),
  body: NullableString,
  headRefOid: NullableString,
  baseRefOid: NullableString,
  commits: Schema.optional(
    Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          commit: Schema.Struct({
            statusCheckRollup: Schema.NullOr(
              Schema.Struct({
                state: Schema.String,
                // Read one by one, so a kind of check this doesn't know is left out rather than failing the PR.
                contexts: Schema.optional(Schema.Struct({ nodes: Schema.optional(Schema.Array(Schema.Unknown)) })),
              }),
            ),
          }),
        }),
      ),
    }),
  ),
  ...conversationFields,
  reviewThreads: Schema.Struct({ nodes: Schema.Array(ThreadNode) }),
})

// The pull request stays undecoded here: its reviewer fields are read by parseReviewers.
const DetailsResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        viewer: Schema.optional(Schema.NullOr(Schema.Struct({ login: Schema.optional(Schema.String) }))),
        repository: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              viewerPermission: NullableString,
              mergeCommitAllowed: Flag,
              squashMergeAllowed: Flag,
              rebaseMergeAllowed: Flag,
              viewerDefaultMergeMethod: NullableString,
              deleteBranchOnMerge: Flag,
              pullRequest: Schema.optional(Schema.Unknown),
            }),
          ),
        ),
      }),
    ),
  ),
})
const BehindResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              pullRequest: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    baseRef: Schema.optional(
                      Schema.NullOr(
                        Schema.Struct({
                          compare: Schema.optional(Schema.NullOr(Schema.Struct({ behindBy: Schema.Number }))),
                        }),
                      ),
                    ),
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
})
const TeamsResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Record(
        Schema.String,
        Schema.NullOr(Schema.Record(Schema.String, Schema.NullOr(Schema.Struct({ name: Schema.String })))),
      ),
    ),
  ),
})

const PASS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const CHECK_ORDER: Record<PrCheck["status"], number> = { fail: 0, cancelled: 1, pending: 2, pass: 3 }

const parseCheck = (node: CheckContextNode): PrCheck => {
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
  const status: PrCheck["status"] =
    node.state === "SUCCESS" ? "pass" : node.state === "PENDING" || node.state === "EXPECTED" ? "pending" : "fail"
  return {
    name: node.context,
    status,
    ...(node.targetUrl ? { url: node.targetUrl } : {}),
  }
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
  return decodeJson(BehindResult, output.stdout)?.data?.repository?.pullRequest?.baseRef?.compare?.behindBy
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
      reviewers.flatMap((r) => (namedBySlug(r) && SLUG.test(r.slug) && !teamNameCache.has(r.slug) ? [r.slug] : [])),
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
    // Unreadable output leaves every team unresolved, as if GitHub returned none.
    const data = decodeJson(TeamsResult, output.stdout)?.data ?? {}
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
  const parsed = decodeJson(DetailsResult, output.stdout)
  if (!parsed) return { status: "error", message: "Unexpected response from GitHub CLI" }
  const viewer = parsed.data?.viewer?.login ?? ""
  const repoNode = parsed.data?.repository
  const rawPr = repoNode?.pullRequest
  if (!rawPr) return { status: "error", message: "Pull request not found" }
  const pr = decode(PrNode, rawPr)
  if (!pr) return { status: "error", message: "Unexpected response from GitHub CLI" }

  const prAuthor = pr.author?.login ?? "ghost"
  const authorNode = pr.author
  const authorProfile = {
    ...(authorNode?.name ? { name: authorNode.name } : {}),
    ...(authorNode?.avatarUrl ? { avatarUrl: authorNode.avatarUrl } : {}),
    ...(authorNode?.url ? { url: authorNode.url } : {}),
  }

  const rollup = pr.commits?.nodes.at(0)?.commit.statusCheckRollup
  // Every check GitHub counts toward the commit's status, so the list and its counts agree with GitHub's. That includes
  // runs a newer run superseded, which can share names with the newer run's checks.
  const checkItems: PrCheck[] = (rollup?.contexts?.nodes ?? [])
    .flatMap((node) => decode(CheckContextNode, node) ?? [])
    .map(parseCheck)
    .sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status] || a.name.localeCompare(b.name))

  const reviewers = await withTeamNames(parseReviewers(rawPr, await codeOwnersPromise))

  const conversation = parseConversation(pr)
  const conversationMore = conversationCursors(pr)
  const behindBy = await behindPromise

  const threads = pr.reviewThreads.nodes.map((thread) => {
    const head = thread.head.nodes.at(0)
    const latest = thread.comments.nodes
    const nodes = head && latest.at(0)?.id !== head.id ? [head, ...latest] : latest
    const hidden = thread.comments.totalCount - nodes.length
    const cursor = thread.comments.pageInfo.startCursor
    return {
      id: thread.id,
      replyTo: nodes.at(0)?.databaseId ?? 0,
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
      diffHunk: nodes.at(0)?.diffHunk ?? "",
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
        (viewer && pr.latestOpinionatedReviews?.nodes?.find((review) => review.author?.login === viewer)?.state) ||
        (pr.viewerLatestReview?.state ?? ""),
      description: pr.body ?? "",
      ...(pr.viewerCanUpdate ? { canEditDescription: true } : {}),
      ...(pr.viewerCanClose ? { canClose: true } : {}),
      ...(pr.viewerCanReopen ? { canReopen: true } : {}),
      headSha: pr.headRefOid ?? "",
      ...(pr.baseRefOid ? { baseSha: pr.baseRefOid } : {}),
      fork: !!pr.isCrossRepository,
      merge: {
        canMerge: ["ADMIN", "MAINTAIN", "WRITE"].includes(repoNode.viewerPermission ?? ""),
        methods: [
          ...(repoNode.mergeCommitAllowed ? (["merge"] as const) : []),
          ...(repoNode.squashMergeAllowed ? (["squash"] as const) : []),
          ...(repoNode.rebaseMergeAllowed ? (["rebase"] as const) : []),
        ],
        defaultMethod: (repoNode.viewerDefaultMergeMethod ?? "MERGE").toLowerCase(),
        deleteBranch: !!repoNode.deleteBranchOnMerge,
        queue: !!pr.isMergeQueueEnabled,
        ...(pr.isInMergeQueue
          ? { pending: "queued" as const }
          : pr.autoMergeRequest
            ? { pending: "auto" as const }
            : {}),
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
