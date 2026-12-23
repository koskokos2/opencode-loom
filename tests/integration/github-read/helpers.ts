import { createRepo } from "../../support/git-fixture"

// The plugin caches pull requests, thread counts and team names by repo for the whole test process, so each test asks
// about a repo no other test (in this folder or elsewhere) uses.
let sequence = 0
export const uniqueRepo = (name = "web") => `acme/read-${name}-${process.pid}-${++sequence}`
export const uniqueOrg = () => `org-${process.pid}-${++sequence}`

/** A checkout whose `origin` is `url`, plus any other remotes by name. */
export function cloneOf(url: string, remotes: Record<string, string> = {}) {
  const repo = createRepo({ name: "github-clone" })
  repo.git("remote", "add", "origin", url)
  for (const [name, remoteUrl] of Object.entries(remotes)) repo.git("remote", "add", name, remoteUrl)
  return repo
}
export const httpsUrl = (repo: string) => `https://github.com/${repo}.git`

export const LOGGED_OUT = "To get started with GitHub CLI, please run:  gh auth login"

/** Patterns that tell the plugin's GraphQL queries apart, for fake `gh` rules. */
export const Q = {
  lists: "/mine: search\\(/",
  light: "/viewer \\{ login \\} search\\(query: \\$q/",
  turns: "/viewerDidAuthor state \\} \\} comments\\(last/",
  statuses: "/nodes\\(ids: \\$ids\\)/",
  byRef: "/p0: repository\\(owner: \\$o0/",
  details: "/isMergeQueueEnabled/",
  behind: "/behindBy/",
  codeOwners: "/codeowners @include/",
  teams: "/organization\\(login:/",
  older: "/withComments: Boolean/",
  earlier: "/on PullRequestReviewThread/",
  viewed: "/viewerViewedState/",
  branches: "/^query=query \\{ viewer \\{ login \\} r0:/",
  names: "/^query=query \\{ r0: repository\\(/",
  reviewSearch:
    "/search\\(query: \\$q, type: ISSUE, first: \\$n\\) \\{ nodes \\{ \\.\\.\\. on PullRequest \\{ id number title url isDraft state/",
  reviewNumber: "/pullRequest\\(number: \\$number\\) \\{ id number title/",
}

/** Escapes text for an exact-argument regex pattern of a fake `gh` rule. */
export const exactly = (text: string) => `/^${text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`

export const time = (iso: string) => Date.parse(iso)

/** A pull request as the list queries return it. */
export function listNode(repo: string, number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `PR_${number}`,
    number,
    title: `Change ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    updatedAt: "2026-03-01T10:00:00Z",
    headRefName: `feature-${number}`,
    baseRefName: "main",
    isCrossRepository: false,
    reviewDecision: "REVIEW_REQUIRED",
    author: { login: "alice" },
    repository: { nameWithOwner: repo },
    comments: { totalCount: 0 },
    reviewThreads: { nodes: [] as { isResolved: boolean; comments: { totalCount: number } }[] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    ...overrides,
  }
}

export const listThread = (isResolved: boolean, comments: number) => ({
  isResolved,
  comments: { totalCount: comments },
})

type TurnComment = { id: string; viewerDidAuthor: boolean; state?: string }
/** A review thread as the "whose turn" lookup reads it; `comments` oldest first, the first one also as `head`. */
export const turnThread = (isResolved: boolean, comments: TurnComment[]) => ({
  isResolved,
  head: { nodes: comments.slice(0, 1) },
  comments: { nodes: comments },
})
export const turnsReply = (...prs: ReturnType<typeof turnThread>[][]) => ({
  data: Object.fromEntries(prs.map((threads, i) => [`p${i}`, { pullRequest: { reviewThreads: { nodes: threads } } }])),
})

type Actor = { login: string; __typename?: string; avatarUrl?: string }
export const user = (login: string): Actor => ({
  login,
  __typename: "User",
  avatarUrl: `https://avatars.example/${login}`,
})
export const bot = (login: string): Actor => ({ login, __typename: "Bot" })

export function commentNode(id: string, createdAt: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    author: user("bob"),
    body: `Comment ${id}`,
    createdAt,
    lastEditedAt: null,
    url: `https://github.com/acme/web/pull/1#issuecomment-${id}`,
    viewerCanUpdate: false,
    viewerCanDelete: false,
    ...overrides,
  }
}

export function reviewNode(id: string, submittedAt: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id,
    author: user("bob"),
    state: "COMMENTED",
    body: `Review ${id}`,
    submittedAt,
    lastEditedAt: null,
    url: `https://github.com/acme/web/pull/1#pullrequestreview-${id}`,
    viewerCanUpdate: false,
    ...overrides,
  }
}

export const page = <T>(nodes: T[], startCursor: string | null = null) => ({
  pageInfo: { hasPreviousPage: startCursor !== null, startCursor },
  nodes,
})

export function threadComment(
  id: string,
  databaseId: number,
  createdAt: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    databaseId,
    author: { ...user("bob"), databaseId: 900 },
    body: `Thread comment ${id}`,
    diffHunk: "@@ -1,2 +1,3 @@\n line\n+added",
    createdAt,
    url: `https://github.com/acme/web/pull/1#discussion_r${databaseId}`,
    viewerCanUpdate: false,
    viewerCanDelete: false,
    state: "SUBMITTED",
    ...overrides,
  }
}

type ThreadComment = ReturnType<typeof threadComment>
/** A review thread of the details query: its first comment and its latest ones, of `total` in all. */
export function detailsThread(
  id: string,
  head: ThreadComment,
  latest: ThreadComment[],
  overrides: Record<string, unknown> = {},
  total = latest[0]?.id === head.id ? latest.length : latest.length + 1,
  startCursor: string | null = null,
) {
  return {
    id,
    isResolved: false,
    isOutdated: false,
    path: "src/app.ts",
    line: 12,
    originalLine: 12,
    startLine: null,
    originalStartLine: null,
    diffSide: "RIGHT",
    head: { nodes: [head] },
    comments: { totalCount: total, pageInfo: { startCursor }, nodes: latest },
    ...overrides,
  }
}

export function checkRun(name: string, overrides: Record<string, unknown> = {}) {
  return {
    __typename: "CheckRun",
    databaseId: null,
    checkSuite: null,
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
    detailsUrl: null,
    startedAt: null,
    completedAt: null,
    ...overrides,
  }
}

export const statusContext = (context: string, state: string, targetUrl: string | null = null) => ({
  __typename: "StatusContext",
  context,
  state,
  targetUrl,
})

/** A pull request as the details query returns it, with nothing optional set. */
export function detailsPr(number: number, overrides: Record<string, unknown> = {}) {
  return {
    isMergeQueueEnabled: false,
    id: `PR_${number}`,
    number,
    title: `Change ${number}`,
    url: `https://github.com/acme/web/pull/${number}`,
    isDraft: false,
    state: "OPEN",
    createdAt: "2026-02-01T09:00:00Z",
    updatedAt: "2026-02-03T09:00:00Z",
    headRefName: "feature",
    baseRefName: "main",
    isCrossRepository: false,
    headRepositoryOwner: { login: "acme" },
    additions: 10,
    deletions: 2,
    changedFiles: 3,
    reviewDecision: null,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    viewerDidAuthor: false,
    viewerCanUpdateBranch: false,
    viewerCanUpdate: false,
    viewerCanClose: false,
    viewerCanReopen: false,
    viewerLatestReview: null,
    body: "Description",
    headRefOid: "a".repeat(40),
    baseRefOid: "b".repeat(40),
    author: { login: "alice", __typename: "User" },
    latestOpinionatedReviews: { nodes: [] },
    latestReviews: { nodes: [] },
    dismissals: { nodes: [] },
    reviewRequests: { nodes: [] },
    commits: { nodes: [] },
    comments: page([]),
    reviews: page([]),
    reviewThreads: { nodes: [] },
    ...overrides,
  }
}

export function detailsReply(
  pr: ReturnType<typeof detailsPr> | null,
  options: { viewer?: string; repository?: Record<string, unknown> } = {},
) {
  return {
    data: {
      viewer: { login: options.viewer ?? "carol" },
      repository: {
        viewerPermission: "READ",
        mergeCommitAllowed: false,
        squashMergeAllowed: false,
        rebaseMergeAllowed: false,
        viewerDefaultMergeMethod: "MERGE",
        deleteBranchOnMerge: false,
        ...options.repository,
        pullRequest: pr,
      },
    },
  }
}

/** One page of the CODEOWNERS query's reply. */
export function codeOwnersReply(options: {
  files: string[]
  next?: string
  text?: string | null
  baseRefName?: string
  defaultBranch?: string
  required?: boolean
  errors?: { kind: string; line: number; column: number }[]
}) {
  const blob = typeof options.text === "string" ? { object: { text: options.text, isTruncated: false } } : null
  return {
    data: {
      repository: {
        defaultBranchRef: { name: options.defaultBranch ?? "main" },
        codeowners: { errors: options.errors ?? [] },
        pullRequest: {
          baseRefName: options.baseRefName ?? "main",
          files: {
            pageInfo: { hasNextPage: !!options.next, endCursor: options.next ?? null },
            nodes: options.files.map((path) => ({ path })),
          },
          baseRef: {
            refUpdateRule: options.required === undefined ? null : { requiresCodeOwnerReviews: options.required },
            rules: { nodes: [] },
            target: { github: blob, root: null, docs: null },
          },
        },
      },
    },
  }
}

/** A pull request as the branch lookup reads it. */
export function branchNode(number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `PR_${number}`,
    number,
    title: `Change ${number}`,
    url: `https://github.com/acme/web/pull/${number}`,
    state: "OPEN",
    isDraft: false,
    viewerDidAuthor: true,
    updatedAt: "2026-03-01T10:00:00Z",
    baseRefName: "main",
    headRefOid: "c".repeat(40),
    baseRefOid: "d".repeat(40),
    reviewDecision: null,
    mergeStateStatus: null,
    commits: { nodes: [] },
    reviewThreads: { nodes: [] },
    latestOpinionatedReviews: { nodes: [] },
    comments: { nodes: [] },
    reviews: { nodes: [] },
    ...overrides,
  }
}

/** A pull request as Review PR's search and lookup read it. */
export function reviewPrNode(repo: string, number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `PR_${number}`,
    number,
    title: `Change ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    state: "OPEN",
    updatedAt: "2026-03-01T10:00:00Z",
    headRefName: `feature-${number}`,
    baseRefName: "main",
    isCrossRepository: false,
    author: { login: "alice" },
    repository: { nameWithOwner: repo },
    headRepositoryOwner: { login: repo.split("/")[0] },
    ...overrides,
  }
}

/** The value of the argument after `flag` whose value starts with `name=`, such as `-f q=…`. */
export const argValue = (args: string[], name: string) =>
  args
    .find((arg, i) => arg.startsWith(`${name}=`) && i > 0 && ["-f", "-F"].includes(args[i - 1]))
    ?.slice(name.length + 1)
