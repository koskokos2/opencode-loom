import { Rpc } from "@opencode/plugin/rpc"

export const GIT_STATE_BATCH_SIZE = 100
export const GIT_STATUS_PRIORITY = { idle: 0, active: 1, refresh: 2, current: 3 } as const

export type GitState = {
  directory: string
  /** The checked-out branch; absent when HEAD is detached. */
  branch?: string
  /** The commit checked out; absent before the first commit. */
  head?: string
  /** Commits on the upstream branch that are not local; absent without an upstream. */
  behind?: number
  /** The upstream branch, such as `origin/main`; absent without one. */
  upstream?: string
  base?: string
  baseBehind?: number
  /** Local commits that are not on the upstream branch; absent without an upstream. */
  ahead?: number
  /**
   * The fork branch a Review PR checkout of a fork follows by URL, as `owner/repo:branch`. Git reports no upstream for
   * it, so ahead and behind count against the PR's latest commit instead, once that commit is local.
   */
  tracking?: string
  /** Changed, added, deleted and untracked files in the working copy. */
  changes: number
  /** Of those, the ones with unstaged changes, untracked files included; absent from states saved before it existed. */
  unstaged?: number
  /** Git's built-in watcher is configured. */
  watched: boolean
}

export type GitWatcher = {
  config: "configured" | "off" | "hook" | "unavailable"
  daemon: "running" | "stopped" | "unsupported" | "incompatible" | "unavailable"
  scope?: string
}

export type GitCheck = {
  directory: string
  durationMs: number
  checkedAt: number
  watcher?: GitWatcher
}

export type RepoHealthIssue = {
  kind: "branches" | "stashes" | "looseObjects" | "packs" | "gcFailed" | "warnings"
  count?: number
}

export type RepoHealth = {
  /** The repository's common git directory, shared by its worktrees. */
  repo: string
  /** The folder a cleanup session starts in. */
  directory: string
  name: string
  /** Empty when nothing needs attention. */
  issues: RepoHealthIssue[]
  /** What the check found, written for the agent asked to clean up. */
  details: string
}

export type GitInfo = {
  version?: string
  executable?: string
  watcherSupported?: boolean
}

export type GitBranch = {
  name: string
  remote: boolean
  /** Worktree that has this local branch checked out. */
  worktree?: string
}

export type GitResult = {
  ok: boolean
  output: string
  /** The stash commit holding the local changes a pull, base merge, rebase or switch set aside. */
  stashBackup?: string
  /**
   * Where a failed stashed action stopped: before the pull, merge or rebase finished, or while reapplying the stash
   * after the pull, merge, rebase or switch.
   */
  mergeStep?: "merge" | "reapply"
  /** Paths a discard left in place because git can't stash them, such as nested repositories. */
  remaining?: string[]
}
export type CommitResult = { ok: boolean; committed: boolean; pushed: boolean; output: string }
export type DraftCommitResult = { ok: boolean; message: string; output: string }

/** A changed file. Status letters follow git: M modified, A added, D deleted, R renamed, C copied, U conflicted. */
export type ChangedFile = {
  path: string
  /** The path before a staged rename or copy. */
  oldPath?: string
  /** Change between HEAD and the index; absent when nothing is staged. */
  staged?: string
  /** Change between the index and the working copy; "?" for an untracked file; absent when nothing is unstaged. */
  unstaged?: string
  stagedAdded: number
  stagedDeleted: number
  unstagedAdded: number
  unstagedDeleted: number
  binary: boolean
  /** For binary and image files, changes whenever either side's bytes do, since their line counts never move. */
  stamp?: string
}

/**
 * `total` counts every changed file; past the listing limit, `files` holds only the first ones in `git status` order
 * (tracked changes, then untracked files). `version` identifies the result; `unchanged` means it matches the version
 * the caller passed, and `files` is then empty.
 */
export type Changes = {
  branch?: string
  files: ChangedFile[]
  total: number
  truncated: boolean
  version?: string
  unchanged?: boolean
}

/** "range" compares two commits, given as `from` and `to`. */
export type DiffMode = "unstaged" | "staged" | "all" | "range"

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
  author?: string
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

/** A pull request linked to a Linear ticket, which may already be merged or closed. */
export type SprintPullRequest = PullRequest & { state: "open" | "merged" | "closed" }

/**
 * How Loom reaches Linear. `status` is the Linear MCP server's (`none`: no such server). `method` is the sign-in
 * OpenCode connects it with and `account` that credential's label (or the environment variable's name); `viewer` is
 * who that is in Linear. `canSignIn`: the server offers OpenCode's OAuth sign-in.
 */
export type LinearAuth = {
  status: "none" | "connected" | "pending" | "disabled" | "needs_auth" | "failed"
  server?: string
  message?: string
  canSignIn?: boolean
  method?: "oauth" | "key" | "external" | "env"
  account?: string
  viewer?: { name: string; email?: string }
}

/** A started OAuth sign-in: open `url`; with `mode` "code" or `paste`, the browser may show a code to paste back. */
export type LinearSignIn =
  | { status: "ok"; attemptID: string; url: string; mode: "auto" | "code"; paste: boolean; expires: number }
  | { status: "unavailable" }

/** One of the user's Linear teams; `cycle` names its current cycle, when it has one. */
export type LinearTeamInfo = { id: string; key: string; name: string; cycle?: string }

/** A ticket in a current Linear cycle with the GitHub pull requests linked to it. */
export type SprintTicket = {
  id: string
  title: string
  url: string
  status: string
  /** Linear's status category: started or completed. */
  statusType: string
  assignee?: string
  /** The team's key. */
  team: string
  prs: SprintPullRequest[]
}

/**
 * The current cycle's tickets with linked pull requests, across the user's Linear teams. `unavailable`: no Linear MCP
 * server is connected; the `gh` statuses are as in PullRequests.
 */
export type SprintPullRequests = {
  status: "ok" | "unavailable" | "needs-auth" | "missing" | "logged-out" | "error"
  message?: string
  cycles: { team: string; name: string; endsAt: number }[]
  tickets: SprintTicket[]
  /** The listed folders whose `origin` is each repo. */
  folders: Record<string, string[]>
  /** When Linear's side was read. */
  at?: number
  /** A refresh is under way; asking again with `poll` soon returns newer data. */
  refreshing?: boolean
  /** The last refresh failed; this is the result from before it. */
  refreshError?: string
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

/** One excerpt of a history search match: who said it and when, or `title` when only the session's title matched. */
export type SessionTextMatch = {
  text: string
  kind: "user" | "assistant" | "compaction" | "title"
  time?: number
  /** The session the text is in: the result's own, or one of its subagents' (`subagent`). */
  session?: string
  messageID?: string
  subagent?: boolean
}

/** Messages around a match, read from the session's history. */
export type SessionTextPreview = {
  status: "ok" | "unavailable" | "error"
  message?: string
  messages: { messageID: string; kind: "user" | "assistant" | "compaction"; text: string; time?: number }[]
}

/** A session whose text matched a history search; matches in its subagents count as its own. */
export type SessionTextResult = {
  sessionID: string
  title: string
  directory: string
  updated: number
  archived: boolean
  fork: boolean
  /** Up to three excerpts; a fork lists only what it added after splitting off. */
  matches: SessionTextMatch[]
  /** No one message (or the title) has every word of the search; listed after the sessions where one does. */
  partial?: boolean
}

/**
 * `unavailable`: OpenCode's full-text index is off, which its experimental `sqlite_fts` flag turns on. `unsupported`:
 * this OpenCode's SQLite can't build the index. `limited`: as many sessions had every word in one message as the
 * search lists at most.
 */
export type SessionTextSearch = {
  status: "ok" | "unavailable" | "unsupported" | "error"
  message?: string
  limited?: boolean
  results: SessionTextResult[]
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
    }
    checks: string
    checkItems: PrCheck[]
    reviewers: PrReviewer[]
    conversation: PrConversationComment[]
    /** Set when GitHub has older comments or review summaries than the ones loaded. */
    conversationMore?: ConversationCursors
    threads: ReviewThread[]
  }
}

/** `time` is when the commit was made (committer date, epoch ms); absent from servers that predate it. */
export type BranchCommit = { sha: string; subject: string; added: number; deleted: number; time?: number }

/** Commits on the branch that `base` lacks, newest first; `from` is where the branch left `base`. */
export type BranchCommits = {
  base?: string
  from?: string
  head?: string
  /** Set when `from` was measured from this base commit (GitHub's), so the range matches the PR's diff. */
  baseSha?: string
  commits: BranchCommit[]
  added: number
  deleted: number
}

/** A PR's head fetched for viewing without a checkout; "mismatch" carries the folder's own repo in `output`. */
export type PrFetch = { ok: true; head: string } | { ok: false; reason: "mismatch" | "error"; output: string }

/**
 * For binary files, `oldSize`/`newSize` are byte sizes of each side; a missing side means the file was added or deleted.
 * `lfs` marks a file stored with Git LFS, whose pointer diff is reported as binary with the real sizes; `lfsMove` says
 * the change moved the file into or out of LFS.
 */
export type FileDiff = {
  patch: string
  binary: boolean
  tooLarge: boolean
  oldSize?: number
  newSize?: number
  lfs?: boolean
  lfsMove?: "in" | "out"
}

/**
 * One side of an image diff. `data` is base64 content, absent when the image is over the preview limit (`tooLarge`) or
 * is a Git LFS object that hasn't been downloaded (`lfsMissing`).
 */
export type ImageSide = { size: number; data?: string; lfs?: boolean; reason?: "tooLarge" | "lfsMissing" }
/** A missing side means the file didn't exist there. */
export type FileImage = { old?: ImageSide; new?: ImageSide }

const IMAGE_SIDE = {
  type: "object",
  properties: {
    size: { type: "number" },
    data: { type: "string" },
    lfs: { type: "boolean" },
    reason: { type: "string", enum: ["tooLarge", "lfsMissing"] },
  },
  required: ["size"],
  additionalProperties: false,
} as const

const directory = { type: "string" } as const
const CHANGED_FILES = {
  type: "array",
  items: {
    type: "object",
    properties: {
      path: { type: "string" },
      oldPath: { type: "string" },
      staged: { type: "string" },
      unstaged: { type: "string" },
      stagedAdded: { type: "number" },
      stagedDeleted: { type: "number" },
      unstagedAdded: { type: "number" },
      unstagedDeleted: { type: "number" },
      binary: { type: "boolean" },
      stamp: { type: "string" },
    },
    required: ["path", "stagedAdded", "stagedDeleted", "unstagedAdded", "unstagedDeleted", "binary"],
    additionalProperties: false,
  },
} as const
const runID = { type: "string" } as const

const result = {
  type: "object",
  properties: { ok: { type: "boolean" }, output: { type: "string" } },
  required: ["ok", "output"],
  additionalProperties: false,
} as const

const pullRequestSchema = {
  type: "object",
  properties: {
    repo: { type: "string" },
    number: { type: "number" },
    title: { type: "string" },
    url: { type: "string" },
    draft: { type: "boolean" },
    branch: { type: "string" },
    updated: { type: "number" },
    review: { type: "string" },
    checks: { type: "string" },
    comments: { type: "number" },
    unresolved: { type: "number" },
    waiting: { type: "number" },
    author: { type: "string" },
    base: { type: "string" },
    fork: { type: "boolean" },
    id: { type: "string" },
  },
  required: [
    "repo",
    "number",
    "title",
    "url",
    "draft",
    "branch",
    "updated",
    "review",
    "checks",
    "comments",
    "unresolved",
  ],
  additionalProperties: false,
} as const

const pullRequestsInput = {
  type: "object",
  properties: { directories: { type: "array", items: { type: "string" } } },
  required: ["directories"],
  additionalProperties: false,
} as const

const pullRequestsOutput = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
    message: { type: "string" },
    repos: { type: "array", items: { type: "string" } },
    folders: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
    prs: { type: "array", items: pullRequestSchema },
    requested: { type: "array", items: pullRequestSchema },
    partial: { type: "boolean" },
  },
  required: ["status", "repos", "folders", "prs"],
  additionalProperties: false,
} as const

const sprintPullRequestsOutput = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "unavailable", "needs-auth", "missing", "logged-out", "error"] },
    message: { type: "string" },
    cycles: {
      type: "array",
      items: {
        type: "object",
        properties: { team: { type: "string" }, name: { type: "string" }, endsAt: { type: "number" } },
        required: ["team", "name", "endsAt"],
        additionalProperties: false,
      },
    },
    tickets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          url: { type: "string" },
          status: { type: "string" },
          statusType: { type: "string" },
          assignee: { type: "string" },
          team: { type: "string" },
          prs: {
            type: "array",
            items: {
              ...pullRequestSchema,
              properties: {
                ...pullRequestSchema.properties,
                state: { type: "string", enum: ["open", "merged", "closed"] },
              },
              required: [...pullRequestSchema.required, "state"],
            },
          },
        },
        required: ["id", "title", "url", "status", "statusType", "team", "prs"],
        additionalProperties: false,
      },
    },
    folders: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
    at: { type: "number" },
    refreshing: { type: "boolean" },
    refreshError: { type: "string" },
  },
  required: ["status", "cycles", "tickets", "folders"],
  additionalProperties: false,
} as const

/**
 * A pull request the agent created or showed in a session. `auto`: the plugin noticed the agent creating it, rather than
 * the agent asking to show it. `at`: when, in epoch ms.
 */
export type AgentPr = { repo: string; number: number; auto: boolean; at: number }

const AGENT_PR = {
  type: "object",
  properties: {
    repo: { type: "string" },
    number: { type: "number" },
    auto: { type: "boolean" },
    at: { type: "number" },
  },
  required: ["repo", "number", "auto", "at"],
  additionalProperties: false,
} as const

const gitState = {
  type: "object",
  properties: {
    directory,
    branch: { type: "string" },
    head: { type: "string" },
    behind: { type: "number" },
    upstream: { type: "string" },
    base: { type: "string" },
    baseBehind: { type: "number" },
    ahead: { type: "number" },
    tracking: { type: "string" },
    changes: { type: "number" },
    unstaged: { type: "number" },
    watched: { type: "boolean" },
  },
  required: ["directory", "changes", "watched"],
  additionalProperties: false,
} as const

const gitCheck = {
  type: "object",
  properties: {
    directory,
    durationMs: { type: "number" },
    checkedAt: { type: "number" },
    watcher: {
      type: "object",
      properties: {
        config: { type: "string", enum: ["configured", "off", "hook", "unavailable"] },
        daemon: { type: "string", enum: ["running", "stopped", "unsupported", "incompatible", "unavailable"] },
        scope: { type: "string" },
      },
      required: ["config", "daemon"],
      additionalProperties: false,
    },
  },
  required: ["directory", "durationMs", "checkedAt"],
  additionalProperties: false,
} as const

// Kept from the plugin's first name: the app keys saved settings and panel tabs by the plugin id, which must match.
export const Loom = Rpc.define({
  id: "opencode-worktree-sidebar",
  methods: {
    gitInfo: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          version: { type: "string" },
          executable: { type: "string" },
          watcherSupported: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
    gitState: {
      input: {
        type: "object",
        properties: {
          directories: { type: "array", items: directory },
          priorities: {
            type: "object",
            additionalProperties: { type: "integer", enum: Object.values(GIT_STATUS_PRIORITY) },
          },
          requestID: { type: "string" },
          fresh: { type: "boolean" },
          refreshWatcher: { type: "boolean" },
          bases: {
            type: "array",
            items: {
              type: "object",
              properties: { directory, branch: directory, base: directory, head: { type: "string" } },
              required: ["directory", "branch"],
              additionalProperties: false,
            },
          },
        },
        required: ["directories"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          states: { type: "array", items: gitState },
          checks: { type: "array", items: gitCheck },
        },
        required: ["states"],
        additionalProperties: false,
      },
    },
    gitBranches: {
      input: {
        type: "object",
        properties: { directory },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          current: { type: "string" },
          /** The remote's default branch, from origin/HEAD. */
          defaultBranch: { type: "string" },
          /** In a linked worktree, the branch it was made for. */
          home: { type: "string" },
          branches: {
            type: "array",
            items: {
              type: "object",
              properties: { name: { type: "string" }, remote: { type: "boolean" }, worktree: { type: "string" } },
              required: ["name", "remote"],
              additionalProperties: false,
            },
          },
        },
        required: ["branches"],
        additionalProperties: false,
      },
    },
    gitChanges: {
      input: {
        type: "object",
        properties: { directory, since: { type: "string" } },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          branch: { type: "string" },
          total: { type: "number" },
          truncated: { type: "boolean" },
          version: { type: "string" },
          unchanged: { type: "boolean" },
          files: CHANGED_FILES,
        },
        required: ["files", "total", "truncated"],
        additionalProperties: false,
      },
    },
    gitFileDiff: {
      input: {
        type: "object",
        properties: {
          directory,
          path: { type: "string" },
          oldPath: { type: "string" },
          mode: { type: "string", enum: ["unstaged", "staged", "all", "range"] },
          untracked: { type: "boolean" },
          ignoreWhitespace: { type: "boolean" },
          from: { type: "string" },
          to: { type: "string" },
        },
        required: ["directory", "path", "mode", "untracked"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          patch: { type: "string" },
          binary: { type: "boolean" },
          tooLarge: { type: "boolean" },
          oldSize: { type: "number" },
          newSize: { type: "number" },
          lfs: { type: "boolean" },
          lfsMove: { type: "string", enum: ["in", "out"] },
        },
        required: ["patch", "binary", "tooLarge"],
        additionalProperties: false,
      },
    },
    gitFileImage: {
      input: {
        type: "object",
        properties: {
          directory,
          path: { type: "string" },
          oldPath: { type: "string" },
          mode: { type: "string", enum: ["unstaged", "staged", "all", "range"] },
          untracked: { type: "boolean" },
          from: { type: "string" },
          to: { type: "string" },
        },
        required: ["directory", "path", "mode", "untracked"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { old: IMAGE_SIDE, new: IMAGE_SIDE },
        additionalProperties: false,
      },
    },
    gitCommits: {
      input: {
        type: "object",
        // `baseSha`: GitHub's tip of the PR's base branch; when it exists locally the branch is measured from it.
        // `head`: a full commit id to measure instead of the checked-out HEAD, such as a fetched PR's head.
        properties: { directory, base: { type: "string" }, baseSha: { type: "string" }, head: { type: "string" } },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          base: { type: "string" },
          from: { type: "string" },
          head: { type: "string" },
          baseSha: { type: "string" },
          added: { type: "number" },
          deleted: { type: "number" },
          commits: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sha: { type: "string" },
                subject: { type: "string" },
                added: { type: "number" },
                deleted: { type: "number" },
                time: { type: "number" },
              },
              required: ["sha", "subject", "added", "deleted"],
              additionalProperties: false,
            },
          },
        },
        required: ["commits", "added", "deleted"],
        additionalProperties: false,
      },
    },
    // Fetches a PR's head commit (and its base branch, when GitHub's base commit is missing) from the folder's origin,
    // without checking anything out. `head` is the commit to show; "mismatch" means origin is another repo.
    gitFetchPr: {
      input: {
        type: "object",
        properties: {
          directory,
          repo: { type: "string" },
          number: { type: "number" },
          headSha: { type: "string" },
          base: { type: "string" },
          baseSha: { type: "string" },
        },
        required: ["directory", "repo", "number"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          head: { type: "string" },
          reason: { type: "string", enum: ["mismatch", "error"] },
          output: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    gitRangeFiles: {
      input: {
        type: "object",
        properties: { directory, from: { type: "string" }, to: { type: "string" } },
        required: ["directory", "from", "to"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { files: CHANGED_FILES, total: { type: "number" } },
        required: ["files", "total"],
        additionalProperties: false,
      },
    },
    // Commits on each side of HEAD and another commit; both are omitted when that commit isn't in the folder.
    gitCompare: {
      input: {
        type: "object",
        properties: { directory, sha: { type: "string" } },
        required: ["directory", "sha"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ahead: { type: "number" }, behind: { type: "number" } },
        additionalProperties: false,
      },
    },
    gitCommit: {
      input: {
        type: "object",
        properties: { directory, message: { type: "string" }, push: { type: "boolean" } },
        required: ["directory", "message"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          committed: { type: "boolean" },
          pushed: { type: "boolean" },
          output: { type: "string" },
        },
        required: ["ok", "committed", "pushed", "output"],
        additionalProperties: false,
      },
    },
    quickActionStatus: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { supported: { type: "boolean" }, installed: { type: "boolean" } },
        required: ["supported", "installed"],
        additionalProperties: false,
      },
    },
    installQuickAction: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: result,
    },
    readClipboard: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "string" },
    },
    polishText: {
      input: {
        type: "object",
        properties: {
          text: { type: "string", minLength: 1 },
          kind: { type: "string", enum: ["commit", "comment"] },
          instructions: { type: "string" },
        },
        required: ["text", "kind", "instructions"],
        additionalProperties: false,
      },
      output: { type: "string" },
    },
    gitDraftCommit: {
      input: {
        type: "object",
        // `instructions` replaces the built-in guidance for the message; the changes are appended either way.
        properties: { directory, instructions: { type: "string", maxLength: 8000 } },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          message: { type: "string" },
          output: { type: "string" },
        },
        required: ["ok", "message", "output"],
        additionalProperties: false,
      },
    },
    gitApplyPatch: {
      input: {
        type: "object",
        properties: {
          directory,
          patch: { type: "string" },
          target: { type: "string", enum: ["stage", "unstage", "discard"] },
        },
        required: ["directory", "patch", "target"],
        additionalProperties: false,
      },
      output: result,
    },
    githubOlderConversation: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          cursors: {
            type: "object",
            properties: { comments: { type: "string" }, reviews: { type: "string" } },
            additionalProperties: false,
          },
        },
        required: ["repo", "number", "cursors"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
          message: { type: "string" },
          conversation: { type: "array" },
          more: { type: "object" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    githubEarlierThreadComments: {
      input: {
        type: "object",
        properties: { threadId: { type: "string" }, cursor: { type: "string" } },
        required: ["threadId", "cursor"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
          message: { type: "string" },
          comments: { type: "array" },
          cursor: { type: "string" },
        },
        required: ["status", "comments"],
        additionalProperties: false,
      },
    },
    githubPullRequest: {
      input: {
        type: "object",
        properties: { repo: { type: "string" }, number: { type: "number" } },
        required: ["repo", "number"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
          message: { type: "string" },
          pr: { type: "object" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    githubResolveThread: {
      input: {
        type: "object",
        properties: { threadId: { type: "string" }, resolved: { type: "boolean" } },
        required: ["threadId", "resolved"],
        additionalProperties: false,
      },
      output: result,
    },
    githubSetCommentTask: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          index: { type: "number" },
          checked: { type: "boolean" },
          expected: { type: "string" },
        },
        required: ["id", "index", "checked", "expected"],
        additionalProperties: false,
      },
      output: result,
    },
    githubEditComment: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, body: { type: "string" }, expected: { type: "string" } },
        required: ["id", "body", "expected"],
        additionalProperties: false,
      },
      output: result,
    },
    githubDeleteComment: {
      input: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      output: result,
    },
    githubCommitSuggestion: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          branch: { type: "string" },
          path: { type: "string" },
          startLine: { type: "number" },
          endLine: { type: "number" },
          original: { type: "array", items: { type: "string" } },
          replacement: { type: "array", items: { type: "string" } },
          message: { type: "string" },
        },
        required: ["repo", "branch", "path", "startLine", "endLine", "original", "replacement", "message"],
        additionalProperties: false,
      },
      output: result,
    },
    githubReplyThread: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          replyTo: { type: "number" },
          body: { type: "string" },
        },
        required: ["repo", "number", "replyTo", "body"],
        additionalProperties: false,
      },
      output: result,
    },
    githubMarkReady: {
      input: {
        type: "object",
        properties: { prId: { type: "string" } },
        required: ["prId"],
        additionalProperties: false,
      },
      output: result,
    },
    githubUpdateBranch: {
      input: {
        type: "object",
        properties: {
          prId: { type: "string" },
          sha: { type: "string" },
          method: { type: "string", enum: ["merge", "rebase"] },
        },
        required: ["prId", "sha", "method"],
        additionalProperties: false,
      },
      output: result,
    },
    githubRerunChecks: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          runs: { type: "array", items: { type: "number" } },
          job: { type: "number" },
          failed: { type: "boolean" },
        },
        required: ["repo"],
        additionalProperties: false,
      },
      output: result,
    },
    githubCommentLines: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          commitId: { type: "string" },
          path: { type: "string" },
          line: { type: "number" },
          side: { type: "string", enum: ["LEFT", "RIGHT"] },
          startLine: { type: "number" },
          startSide: { type: "string", enum: ["LEFT", "RIGHT"] },
          body: { type: "string" },
        },
        required: ["repo", "number", "commitId", "path", "line", "side", "body"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" }, output: { type: "string" }, url: { type: "string" } },
        required: ["ok", "output"],
        additionalProperties: false,
      },
    },
    githubMergePullRequest: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          sha: { type: "string" },
          method: { type: "string", enum: ["merge", "squash", "rebase"] },
          title: { type: "string" },
          branch: { type: "string" },
          deleteBranch: { type: "boolean" },
        },
        required: ["repo", "number", "sha", "method"],
        additionalProperties: false,
      },
      output: result,
    },
    githubViewedFiles: {
      input: {
        type: "object",
        properties: { repo: { type: "string" }, number: { type: "number" } },
        required: ["repo", "number"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          output: { type: "string" },
          files: {
            type: "object",
            additionalProperties: { type: "string", enum: ["VIEWED", "UNVIEWED", "DISMISSED"] },
          },
        },
        required: ["ok", "output", "files"],
        additionalProperties: false,
      },
    },
    githubPrFiles: {
      input: {
        type: "object",
        properties: { repo: { type: "string" }, number: { type: "number" } },
        required: ["repo", "number"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          output: { type: "string" },
          headSha: { type: "string" },
          files: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                oldPath: { type: "string" },
                status: { type: "string", enum: ["A", "M", "D", "R", "C"] },
                added: { type: "number" },
                deleted: { type: "number" },
                patch: { type: "string" },
              },
              required: ["path", "status", "added", "deleted"],
              additionalProperties: false,
            },
          },
          truncated: { type: "boolean" },
        },
        required: ["ok", "output", "files", "truncated"],
        additionalProperties: false,
      },
    },
    githubSetViewed: {
      input: {
        type: "object",
        properties: { prId: { type: "string" }, path: { type: "string" }, viewed: { type: "boolean" } },
        required: ["prId", "path", "viewed"],
        additionalProperties: false,
      },
      output: result,
    },
    githubRequestChanges: {
      input: {
        type: "object",
        properties: { repo: { type: "string" }, number: { type: "number" }, body: { type: "string" } },
        required: ["repo", "number", "body"],
        additionalProperties: false,
      },
      output: result,
    },
    githubSetPullRequestState: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          state: { type: "string", enum: ["closed", "open"] },
          comment: { type: "string" },
        },
        required: ["repo", "number", "state"],
        additionalProperties: false,
      },
      output: result,
    },
    githubApprovePullRequest: {
      input: {
        type: "object",
        properties: { repo: { type: "string" }, number: { type: "number" } },
        required: ["repo", "number"],
        additionalProperties: false,
      },
      output: result,
    },
    githubCommentPullRequest: {
      input: {
        type: "object",
        properties: {
          repo: { type: "string" },
          number: { type: "number" },
          body: { type: "string" },
        },
        required: ["repo", "number", "body"],
        additionalProperties: false,
      },
      output: result,
    },
    githubPullRequests: {
      input: pullRequestsInput,
      output: pullRequestsOutput,
    },
    githubPullRequestList: {
      input: {
        type: "object",
        properties: {
          directories: { type: "array", items: { type: "string" } },
          only: { type: "string", enum: ["mine", "requested"] },
        },
        required: ["directories", "only"],
        additionalProperties: false,
      },
      output: pullRequestsOutput,
    },
    linearAvailable: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { available: { type: "boolean" } },
        required: ["available"],
        additionalProperties: false,
      },
    },
    linearAuth: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["none", "connected", "pending", "disabled", "needs_auth", "failed"] },
          server: { type: "string" },
          message: { type: "string" },
          canSignIn: { type: "boolean" },
          method: { type: "string", enum: ["oauth", "key", "external", "env"] },
          account: { type: "string" },
          viewer: {
            type: "object",
            properties: { name: { type: "string" }, email: { type: "string" } },
            required: ["name"],
            additionalProperties: false,
          },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    linearSignIn: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "unavailable"] },
          attemptID: { type: "string" },
          url: { type: "string" },
          mode: { type: "string", enum: ["auto", "code"] },
          paste: { type: "boolean" },
          expires: { type: "number" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    linearSignInStatus: {
      input: {
        type: "object",
        properties: { attemptID: { type: "string" } },
        required: ["attemptID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["pending", "complete", "failed", "expired"] },
          message: { type: "string" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    linearSignInComplete: {
      input: {
        type: "object",
        properties: { attemptID: { type: "string" }, code: { type: "string" } },
        required: ["attemptID", "code"],
        additionalProperties: false,
      },
      output: result,
    },
    linearSignInCancel: {
      input: {
        type: "object",
        properties: { attemptID: { type: "string" } },
        required: ["attemptID"],
        additionalProperties: false,
      },
      output: { type: "object", properties: {}, additionalProperties: false },
    },
    linearTeams: {
      input: {
        type: "object",
        properties: { fresh: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "unavailable", "needs-auth", "error"] },
          message: { type: "string" },
          teams: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                key: { type: "string" },
                name: { type: "string" },
                cycle: { type: "string" },
              },
              required: ["id", "key", "name"],
              additionalProperties: false,
            },
          },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    linearSprintPrs: {
      input: {
        type: "object",
        properties: {
          directories: { type: "array", items: { type: "string" } },
          force: { type: "boolean" },
          /** Linear team ids to leave out. */
          hiddenTeams: { type: "array", items: { type: "string" } },
          /** Only the latest result, without starting a refresh. */
          poll: { type: "boolean" },
        },
        required: ["directories"],
        additionalProperties: false,
      },
      output: sprintPullRequestsOutput,
    },
    githubPullRequestStatuses: {
      input: {
        type: "object",
        properties: { ids: { type: "array", items: { type: "string" } }, merge: { type: "boolean" } },
        required: ["ids"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "error"] },
          message: { type: "string" },
          statuses: {
            type: "object",
            additionalProperties: {
              type: "object",
              properties: { review: { type: "string" }, checks: { type: "string" }, mergeState: { type: "string" } },
              required: ["review", "checks"],
              additionalProperties: false,
            },
          },
        },
        required: ["status", "statuses"],
        additionalProperties: false,
      },
    },
    githubBranchPullRequests: {
      input: {
        type: "object",
        properties: {
          folders: {
            type: "array",
            items: {
              type: "object",
              properties: { directory, branch: { type: "string" } },
              required: ["directory", "branch"],
              additionalProperties: false,
            },
          },
        },
        required: ["folders"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
          prs: {
            type: "object",
            additionalProperties: {
              type: "object",
              properties: {
                repo: { type: "string" },
                branch: { type: "string" },
                number: { type: "number" },
                title: { type: "string" },
                url: { type: "string" },
                base: { type: "string" },
                state: { type: "string", enum: ["draft", "open", "merged"] },
                id: { type: "string" },
                headSha: { type: "string" },
                baseSha: { type: "string" },
                review: { type: "string" },
                checks: { type: "string" },
                mergeState: { type: "string" },
                waiting: { type: "number" },
                approvals: { type: "number" },
                othersCommentedAt: { type: "number" },
                byOthers: { type: "boolean" },
              },
              required: ["repo", "branch", "base", "number", "title", "url", "state"],
              additionalProperties: false,
            },
          },
        },
        required: ["status", "prs"],
        additionalProperties: false,
      },
    },
    gitFetch: {
      input: {
        type: "object",
        properties: { directories: { type: "array", items: { type: "string" } }, periodMs: { type: "number" } },
        required: ["directories"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { fetched: { type: "array", items: { type: "string" } } },
        required: ["fetched"],
        additionalProperties: false,
      },
    },
    gitHealth: {
      input: {
        type: "object",
        properties: {
          directories: { type: "array", items: { type: "string" } },
          branches: { type: "number" },
          stashes: { type: "number" },
          fresh: { type: "boolean" },
        },
        required: ["directories", "branches", "stashes"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          repos: {
            type: "array",
            items: {
              type: "object",
              properties: {
                repo: { type: "string" },
                directory: { type: "string" },
                name: { type: "string" },
                issues: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      kind: {
                        type: "string",
                        enum: ["branches", "stashes", "looseObjects", "packs", "gcFailed", "warnings"],
                      },
                      count: { type: "number" },
                    },
                    required: ["kind"],
                    additionalProperties: false,
                  },
                },
                details: { type: "string" },
              },
              required: ["repo", "directory", "name", "issues", "details"],
              additionalProperties: false,
            },
          },
        },
        required: ["repos"],
        additionalProperties: false,
      },
    },
    gitStage: {
      input: {
        type: "object",
        properties: { directory, paths: { type: "array", items: { type: "string" } } },
        required: ["directory", "paths"],
        additionalProperties: false,
      },
      output: result,
    },
    gitUnstage: {
      input: {
        type: "object",
        properties: { directory, paths: { type: "array", items: { type: "string" } } },
        required: ["directory", "paths"],
        additionalProperties: false,
      },
      output: result,
    },
    gitRevert: {
      input: {
        type: "object",
        properties: {
          directory,
          tracked: { type: "array", items: { type: "string" } },
          untracked: { type: "array", items: { type: "string" } },
        },
        required: ["directory", "tracked", "untracked"],
        additionalProperties: false,
      },
      output: result,
    },
    gitDiscardAll: {
      input: {
        type: "object",
        properties: { directory },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        ...result,
        properties: {
          ...result.properties,
          stashBackup: { type: "string" },
          remaining: { type: "array", items: { type: "string" } },
        },
      },
    },
    gitMergeBase: {
      input: {
        type: "object",
        properties: {
          directory,
          runID,
          branch: directory,
          base: directory,
          stash: { type: "boolean" },
          rebase: { type: "boolean" },
        },
        required: ["directory", "runID", "branch", "base", "stash"],
        additionalProperties: false,
      },
      output: {
        ...result,
        properties: {
          ...result.properties,
          stashBackup: { type: "string" },
          mergeStep: { type: "string", enum: ["merge", "reapply"] },
        },
      },
    },
    gitPull: {
      input: {
        type: "object",
        properties: { directory, runID, stash: { type: "boolean" } },
        required: ["directory", "runID"],
        additionalProperties: false,
      },
      output: {
        ...result,
        properties: {
          ...result.properties,
          stashBackup: { type: "string" },
          mergeStep: { type: "string", enum: ["merge", "reapply"] },
        },
      },
    },
    gitPush: {
      input: {
        type: "object",
        properties: { directory, runID },
        required: ["directory", "runID"],
        additionalProperties: false,
      },
      output: result,
    },
    gitSwitch: {
      input: {
        type: "object",
        properties: {
          directory,
          runID,
          branch: { type: "string" },
          remote: { type: "boolean" },
          stash: { type: "boolean" },
        },
        required: ["directory", "runID", "branch", "remote"],
        additionalProperties: false,
      },
      output: {
        ...result,
        properties: {
          ...result.properties,
          stashBackup: { type: "string" },
          mergeStep: { type: "string", enum: ["reapply"] },
        },
      },
    },
    // Each folder's GitHub repo, from its `origin`, and the repos of all its remotes, such as a fork's `upstream`;
    // folders without one are left out.
    githubFolderRepos: {
      input: {
        type: "object",
        properties: { directories: { type: "array", items: directory } },
        required: ["directories"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          repos: { type: "object", additionalProperties: { type: "string" } },
          remotes: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
        },
        required: ["repos"],
        additionalProperties: false,
      },
    },
    // The pull requests the agent recently created or showed in each of these sessions, oldest first; sessions without
    // any are left out.
    agentPrs: {
      input: {
        type: "object",
        properties: { sessionIDs: { type: "array", items: { type: "string" } } },
        required: ["sessionIDs"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { prs: { type: "object", additionalProperties: { type: "array", items: AGENT_PR } } },
        required: ["prs"],
        additionalProperties: false,
      },
    },
    githubSearchReviewPrs: {
      input: {
        type: "object",
        properties: { directory, query: { type: "string" } },
        required: ["directory", "query"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "missing", "logged-out", "error", "mismatch", "no-repo"] },
          message: { type: "string" },
          repo: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                repo: { type: "string" },
                number: { type: "number" },
                title: { type: "string" },
                url: { type: "string" },
                branch: { type: "string" },
                base: { type: "string" },
                author: { type: "string" },
                draft: { type: "boolean" },
                state: { type: "string", enum: ["open", "merged", "closed"] },
                fork: { type: "boolean" },
                updated: { type: "number" },
                id: { type: "string" },
              },
              required: [
                "repo",
                "number",
                "title",
                "url",
                "branch",
                "base",
                "author",
                "draft",
                "state",
                "fork",
                "updated",
              ],
              additionalProperties: false,
            },
          },
        },
        required: ["status", "items"],
        additionalProperties: false,
      },
    },
    // Searches the text of sessions, in every project or the one this location belongs to; an empty query only
    // reports whether search is available.
    sessionTextSearch: {
      input: {
        type: "object",
        properties: { query: { type: "string" }, scope: { type: "string", enum: ["all", "project"] } },
        required: ["query"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "unavailable", "unsupported", "error"] },
          message: { type: "string" },
          limited: { type: "boolean" },
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sessionID: { type: "string" },
                title: { type: "string" },
                directory: { type: "string" },
                updated: { type: "number" },
                archived: { type: "boolean" },
                fork: { type: "boolean" },
                matches: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      text: { type: "string" },
                      kind: { type: "string", enum: ["user", "assistant", "compaction", "title"] },
                      time: { type: "number" },
                      session: { type: "string" },
                      messageID: { type: "string" },
                      subagent: { type: "boolean" },
                    },
                    required: ["text", "kind"],
                    additionalProperties: false,
                  },
                },
                partial: { type: "boolean" },
              },
              required: ["sessionID", "title", "directory", "updated", "archived", "fork", "matches"],
              additionalProperties: false,
            },
          },
        },
        required: ["status", "results"],
        additionalProperties: false,
      },
    },
    // The messages around one history search match, for its preview.
    sessionTextRead: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, messageID: { type: "string" } },
        required: ["sessionID", "messageID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "unavailable", "error"] },
          message: { type: "string" },
          messages: {
            type: "array",
            items: {
              type: "object",
              properties: {
                messageID: { type: "string" },
                kind: { type: "string", enum: ["user", "assistant", "compaction"] },
                text: { type: "string" },
                time: { type: "number" },
              },
              required: ["messageID", "kind", "text"],
              additionalProperties: false,
            },
          },
        },
        required: ["status", "messages"],
        additionalProperties: false,
      },
    },
    githubReviewCheckout: {
      input: {
        type: "object",
        properties: { directory, runID, repo: { type: "string" }, number: { type: "number" } },
        required: ["directory", "runID", "repo", "number"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          reason: { type: "string", enum: ["dirty", "worktree", "mismatch", "error"] },
          output: { type: "string" },
          branch: { type: "string" },
          base: { type: "string" },
          worktree: { type: "string" },
        },
        required: ["ok", "output"],
        additionalProperties: false,
      },
    },
  },
  events: {
    gitStateChecked: {
      schema: {
        type: "object",
        properties: { requestID: { type: "string" }, directory, state: gitState, check: gitCheck },
        required: ["requestID", "directory"],
        additionalProperties: false,
      },
    },
    // Sent when a background fetch of a repository succeeds, with every folder asked about that belongs to it.
    fetched: {
      schema: {
        type: "object",
        properties: { directories: { type: "array", items: { type: "string" } } },
        required: ["directories"],
        additionalProperties: false,
      },
    },
    // Sent after a stage, unstage, revert, commit, pull, push or branch switch, so every window showing that folder
    // refreshes.
    changed: {
      schema: {
        type: "object",
        properties: { directory: { type: "string" } },
        required: ["directory"],
        additionalProperties: false,
      },
    },
    output: {
      schema: {
        type: "object",
        properties: { runID: { type: "string" }, text: { type: "string" } },
        required: ["runID", "text"],
        additionalProperties: false,
      },
    },
    // The agent created or showed a pull request in a session; also kept for agentPrs.
    openPr: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" }, ...AGENT_PR.properties },
        required: ["sessionID", ...AGENT_PR.required],
        additionalProperties: false,
      },
    },
  },
})
