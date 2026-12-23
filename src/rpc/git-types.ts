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
  /**
   * Where `git push` sends the branch, as `owner/repo:branch`, and empty when git would refuse. Absent when it's plainly
   * the upstream on `origin`, or not known, as without an upstream.
   */
  pushes?: string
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
export type CommitResult = { ok: boolean; committed: boolean; pushed: boolean; output: string; changed?: boolean }
export type DraftCommitResult = { ok: boolean; message: string; output: string; snapshot?: string }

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
  /** Changes whenever the file's diff could, since an edit can leave its line counts as they were. */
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

/** Checkouts and repositories inside a folder, relative to it, that deleting the folder would delete too. */
export type NestedCheckouts = {
  worktrees: string[]
  repositories: string[]
  /** False when some subfolders couldn't be looked through. */
  complete: boolean
  /**
   * Only for a worktree that git refuses to delete without force because of its submodules: the work each of them would
   * lose, in words. `complete` is false when some couldn't be checked.
   */
  submodules?: { unsaved: string[]; complete: boolean }
}
