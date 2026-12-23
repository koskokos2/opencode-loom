/**
 * An open or draft pull request. `review` is GitHub's review decision (APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED)
 * and `checks` the latest commit's check rollup (SUCCESS, FAILURE, ERROR, PENDING, EXPECTED); both empty when unknown.
 * `comments` counts conversation and review comments; `unresolved` counts open review threads, and `waiting`, set only
 * on the user's own PRs, those where someone else had the last word.
 */
export type PullRequest = {
  repo: string
  number: number
  title: string
  url: string
  draft: boolean
  branch: string
  updated: number
  review: string
  checks: string
  comments: number
  unresolved: number
  waiting?: number
  /** Has more review threads than were counted, so others may be waiting. Left out once the PR panel counted them all. */
  moreThreads?: boolean
  author?: string
  reviewers?: string[]
  headSha?: string
  base?: string
  /** The head branch lives in a fork. */
  fork?: boolean
  /** GraphQL node id, for githubPullRequestStatuses. */
  id?: string
  /** GitHub's merge state, as in BranchPullRequest; only asked for on the user's own PRs. */
  mergeState?: string
}

/**
 * Review decisions and check rollups by pull request id, filled in after a partial list; `mergeState` only when asked
 * for with `merge`.
 */
export type PullRequestStatuses = {
  status: "ok" | "error"
  message?: string
  statuses: Record<string, { review: string; checks: string; mergeState?: string }>
}

/** `missing`: no `gh` on the PATH; `logged-out`: `gh` isn't signed in; `error`: anything else, with `message`. */
export type PullRequests = {
  status: "ok" | "missing" | "logged-out" | "error"
  message?: string
  /** Which repositories GitHub left out of lists that did load. */
  notice?: string
  repos: string[]
  /** The listed folders whose `origin` is each repo. */
  folders: Record<string, string[]>
  /** The `gh` user's own open and draft pull requests. */
  prs: PullRequest[]
  /** Other people's open pull requests waiting on the `gh` user's review. */
  requested?: PullRequest[]
  /** Review decisions and checks aren't loaded yet; githubPullRequestStatuses fills them in. */
  partial?: boolean
}

/** The open, draft or merged pull request for a folder's checked-out branch (closed PRs are ignored). */
export type BranchPullRequest = {
  repo: string
  branch: string
  /** The branch the PR merges into. */
  base: string
  number: number
  title: string
  url: string
  state: "draft" | "open" | "merged"
  /** GraphQL node id, for marking files as viewed. */
  id?: string
  /** The PR's latest commit on GitHub. */
  headSha?: string
  /** The latest commit of the base branch on GitHub; GitHub's PR diff starts where the PR left it. */
  baseSha?: string
  /** GitHub's review decision: APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED. */
  review?: string
  /** The latest commit's check rollup: SUCCESS, FAILURE, ERROR, PENDING or EXPECTED. */
  checks?: string
  /** GitHub's merge state: CLEAN, BLOCKED, BEHIND, DIRTY (conflicts), UNSTABLE, HAS_HOOKS, DRAFT or UNKNOWN. */
  mergeState?: string
  /** Open review threads where someone else had the last word and it's your PR or you've joined in, from the first 100. */
  waiting?: number
  /** As in PullRequest. */
  moreThreads?: boolean
  /** Reviewers whose latest opinionated review approves, counted from the first 50. */
  approvals?: number
  /** When someone other than you last left a conversation comment or review summary, in ms. */
  othersCommentedAt?: number
  /** Someone other than you opened the PR. */
  byOthers?: boolean
}

/** A pull request offered by Review PR's search, in one repo. */
export type ReviewPrItem = {
  repo: string
  number: number
  title: string
  url: string
  branch: string
  base: string
  author: string
  draft: boolean
  state: "open" | "merged" | "closed"
  /** The head branch lives in a fork. */
  fork: boolean
  updated: number
  /** GraphQL node id, for githubPullRequestStatuses. */
  id?: string
}

/** `mismatch`: a pasted URL points at another repo; `no-repo`: the folder's `origin` isn't on github.com. */
export type ReviewPrSearch = {
  status: "ok" | "missing" | "logged-out" | "error" | "mismatch" | "no-repo"
  message?: string
  repo?: string
  items: ReviewPrItem[]
}

/**
 * The outcome of checking a PR out for review. `dirty`: the folder has uncommitted changes; `worktree`: the PR's
 * branch is checked out in another worktree (`worktree`); `mismatch`: the PR is in another repo than the folder.
 */
export type ReviewCheckout = {
  ok: boolean
  reason?: "dirty" | "worktree" | "mismatch" | "error"
  output: string
  branch?: string
  base?: string
  worktree?: string
}

export type BranchPullRequests = {
  status: "ok" | "missing" | "logged-out" | "error"
  prs: Record<string, BranchPullRequest>
}

export type ReviewComment = {
  /** GraphQL node id, for editing the comment. */
  id: string
  author: string
  /** The author's GitHub user ID, for crediting them as co-author of a suggestion. */
  authorId?: number
  avatarUrl?: string
  isBot: boolean
  body: string
  created: number
  url: string
  /** The `gh` user may edit the comment, such as ticking its checklist. */
  canEdit?: boolean
  canDelete?: boolean
  /** Part of the `gh` user's review that isn't submitted yet, so only they can see it. */
  pending?: boolean
}

export type ReviewThread = {
  /** GraphQL node id, for resolving the thread. */
  id: string
  /** REST id of the thread's first comment, for replying to it. */
  replyTo: number
  path: string
  /** The last line the thread is on: at the PR's head, or where it was made once outdated. */
  line: number
  /** The first line of a multi-line thread at the PR's head. */
  startLine?: number
  /** The line range the thread was made on, in the diff hunk it was made on. */
  originalLine?: number
  originalStartLine?: number
  /** On removed lines (the diff's left side), where suggestions don't apply. */
  leftSide?: boolean
  outdated: boolean
  resolved: boolean
  diffHunk: string
  /** The first comment, then the latest ones; `earlier` counts those between, which githubEarlierThreadComments pages. */
  comments: ReviewComment[]
  earlier?: { count: number; cursor: string }
}

/** A page of a review thread's comments older than the ones shown, oldest first; `cursor` pages further back. */
export type EarlierThreadComments = {
  status: "ok" | "missing" | "logged-out" | "error"
  message?: string
  comments: ReviewComment[]
  cursor?: string
}

export type PrCheck = {
  name: string
  status: "pass" | "fail" | "cancelled" | "pending"
  url?: string
  duration?: number
  /** Set for GitHub Actions jobs: the job and the workflow run it belongs to, which `gh run rerun` takes. */
  jobId?: number
  runId?: number
}

export type PrReviewer = {
  /** A person's login, or a team's display name. */
  login: string
  /** `commented`: their latest review only commented, so it neither approves nor blocks. */
  state: "approved" | "changes" | "commented" | "dismissed" | "pending"
  /** A person's full name, when they have set one. */
  name?: string
  team?: boolean
  /** A team's org/slug, such as `acme/payments`. */
  slug?: string
  avatarUrl?: string
  /** Their profile or team page on GitHub. */
  url?: string
  /** When they approved, requested changes or commented. */
  at?: number
  /** Asked to review again while their approval or change request still counts. */
  rerequested?: boolean
  /** Their approval or change request doesn't count because they can't push to the repository. */
  uncounted?: boolean
  /** The PR needs review and a CODEOWNERS line they're on has no approval yet. */
  codeOwner?: boolean
  /**
   * Why a code owner GitHub isn't requesting is listed: a comment-only review closed the request, its approval was
   * dismissed, GitHub requests code owners once a draft is ready, or the request was removed.
   */
  codeOwnerReason?: { kind: "commented"; by: string } | { kind: "dismissed" | "draft" | "needed" }
  /** Changed files this owner owns on lines that still need an approval. */
  ownedFiles?: number
  /** Teams this review was submitted for as their code owner. */
  codeOwnerFor?: string[]
  /** Their latest review was dismissed; kept when they're asked to review again. */
  dismissed?: {
    /** When it was dismissed. */
    at?: number
    /** What the dismissed review was. */
    previous?: "approved" | "changes"
  }
}

export type PrConversationComment = {
  id: string
  author: string
  avatarUrl?: string
  isBot: boolean
  role?: string
  body: string
  created: number
  /** When the comment was last edited, if ever. */
  edited?: number
  url: string
  /** The `gh` user may edit the comment, such as ticking its checklist. */
  canEdit?: boolean
  /** The `gh` user may delete the comment; never set on review summaries. */
  canDelete?: boolean
}

/** Where a pull request's older comments and review summaries start; a side is absent once nothing is older. */
export type ConversationCursors = { comments?: string; reviews?: string }

export type OlderConversation = {
  status: "ok" | "missing" | "logged-out" | "error"
  message?: string
  conversation?: PrConversationComment[]
  more?: ConversationCursors
}

/** A file a pull request changes, with GitHub's patch for it; GitHub omits the patch of binary and very large files. */
export type PrFilePatch = {
  path: string
  oldPath?: string
  status: "A" | "M" | "D" | "R" | "C"
  added: number
  deleted: number
  patch?: string
}

export type PrFilePatches = {
  ok: boolean
  output: string
  /** The commit the patches are of. */
  headSha?: string
  files: PrFilePatch[]
  /** GitHub stopped listing files before the end. */
  truncated: boolean
}

export type PullRequestDetails = {
  status: "ok" | "missing" | "logged-out" | "error"
  message?: string
  pr?: {
    /** GraphQL node id, for marking a draft ready for review. */
    id: string
    repo: string
    number: number
    title: string
    url: string
    author: string
    authorProfile?: {
      /** Their full name, when they have set one. */
      name?: string
      avatarUrl?: string
      /** Their profile page on GitHub. */
      url?: string
    }
    draft: boolean
    state: string
    created: number
    updated: number
    branch: string
    /** The local branch Review PR checks the PR out to: `owner/branch` for a fork, else `branch`. */
    localBranch: string
    base: string
    additions: number
    deletions: number
    files: number
    review: string
    mergeable: string
    mergeState: string
    /** Commits on the base branch that the PR's head lacks; absent when GitHub couldn't compare them. */
    behindBy?: number
    /** The `gh` user opened this PR, so GitHub won't let them approve it. */
    viewerIsAuthor: boolean
    /** The `gh` user may update this PR's branch from its base on GitHub. */
    canUpdateBranch?: boolean
    /** The `gh` user's login; empty if GitHub didn't report it. */
    viewer?: string
    /** The `gh` user's latest review state (APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING), or empty. */
    viewerReview: string
    /** The PR's description as Markdown; empty when it has none. */
    description: string
    /** The `gh` user may edit the description, such as ticking its checklist. */
    canEditDescription?: boolean
    /** The `gh` user may close this open PR. */
    canClose?: boolean
    /** The `gh` user may reopen this closed PR. */
    canReopen?: boolean
    /** The PR's latest commit on GitHub. */
    headSha: string
    /** The latest commit of the base branch on GitHub; GitHub's PR diff starts where the PR left it. */
    baseSha?: string
    /** The head branch lives in a fork. */
    fork?: boolean
    /** What merging allows: the viewer's permission, the repo's merge methods and settings, and a merge queue. */
    merge?: {
      canMerge: boolean
      methods: ("merge" | "squash" | "rebase")[]
      defaultMethod: string
      /** The repo deletes head branches itself once their PR merges. */
      deleteBranch: boolean
      queue: boolean
      pending?: PendingMerge
    }
    checks: string
    checkItems: PrCheck[]
    reviewers: PrReviewer[]
    conversation: PrConversationComment[]
    /** Set when GitHub has older comments or review summaries than the ones loaded. */
    conversationMore?: ConversationCursors
    threads: ReviewThread[]
    /** How many of GitHub's checks and review threads aren't in `checkItems` and `threads`; absent when all are. */
    missing?: { checks?: number; threads?: number }
  }
}

/** What a pull request's header shows and its diff is read from: the part of its details GitHub answers fastest. */
export type PullRequestSummary = Pick<
  NonNullable<PullRequestDetails["pr"]>,
  | "id"
  | "viewer"
  | "headSha"
  | "baseSha"
  | "fork"
  | "repo"
  | "number"
  | "title"
  | "url"
  | "author"
  | "authorProfile"
  | "draft"
  | "state"
  | "created"
  | "updated"
  | "branch"
  | "base"
  | "additions"
  | "deletions"
  | "description"
>

/**
 * A pull request the agent created or showed in a session. `auto`: the plugin noticed the agent creating it, rather than
 * the agent asking to show it. `at`: when, in epoch ms.
 */
export type AgentPr = { repo: string; number: number; auto: boolean; at: number }
export type PendingMerge = "queued" | "auto" | "pending"
