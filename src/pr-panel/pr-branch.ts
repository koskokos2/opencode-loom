import type { GitState } from "../rpc/git-types"

/** Whether the branch follows one of another name, such as the `main` it started from: its counts and a pull aren't about
 * the PR then. */
export const followsOther = (pr: { branch: string }, upstream: string | undefined) =>
  !!upstream && !upstream.endsWith(`/${pr.branch}`)

/** Whether a repository's name is the PR's. A link from before a rename opens the PR under the old name, but its URL
 * always has the current one. */
export const inRepo = (pr: { repo: string; url: string }, name: string | undefined) => {
  const now = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(pr.url)?.[1]
  return !!name && [pr.repo, now].some((repo) => repo?.toLowerCase() === name.toLowerCase())
}

type OwnedPr = {
  repo: string
  url: string
  branch: string
  base?: string
  fork?: boolean
  author?: string
  /** `owner/branch` for a fork; the PR lists don't have it, and go by the author. */
  localBranch?: string
  viewerIsAuthor?: boolean
}

/**
 * Whether the folder is on the PR's own branch, so a pull or push there reaches the PR. A fork's branch can share its
 * name with one of the base repository's, such as `main`: then where the local branch pushes or what it follows tells them
 * apart. Keep the same as `onPrBranch` in gui/pr-repo.js.
 * @param origin The repository of the folder's `origin`.
 */
export function onPrBranch(
  pr: OwnedPr,
  git: Pick<GitState, "branch" | "upstream" | "tracking" | "pushes" | "base"> | undefined,
  origin: string | undefined,
) {
  if (!git?.branch) return false
  if (git.branch === (pr.localBranch || (pr.fork && pr.author ? `${pr.author}/${pr.branch}` : pr.branch))) return true
  if (git.branch !== pr.branch) return false
  if (!pr.fork) return true
  const owner = pr.localBranch?.slice(0, -pr.branch.length - 1).toLowerCase()
  const from = (repo: string, who: string | undefined) => !!who && repo.toLowerCase().startsWith(`${who}/`)
  if (git.tracking) {
    const split = git.tracking.indexOf(":")
    const repo = git.tracking.slice(0, split)
    return git.tracking.slice(split + 1) === pr.branch && !inRepo(pr, repo) && (!owner || from(repo, owner))
  }
  const shared = pr.branch === pr.base || pr.branch === git.base
  const isFork = (repo: string) =>
    !inRepo(pr, repo) && (from(repo, owner ?? pr.author?.toLowerCase()) || (!owner && !shared))
  if (git.pushes) {
    const split = git.pushes.indexOf(":")
    return git.pushes.slice(split + 1) === pr.branch && isFork(git.pushes.slice(0, split))
  }
  // Your own branch that was pushed to the fork by name: a plain `git push` goes nowhere, and the prompt says where to.
  if (git.pushes === "" && pr.viewerIsAuthor && !shared) return true
  const ownClone = !!origin && isFork(origin)
  if (!git.upstream) return ownClone || !shared
  const slash = git.upstream.indexOf("/")
  const remote = git.upstream.slice(0, slash)
  if (remote === "origin" || git.upstream.slice(slash + 1) !== pr.branch) return ownClone
  // Beside a clone of the PR's repository, another remote is a fork; beside a fork, it's likely the PR's repository.
  return inRepo(pr, origin) || remote.toLowerCase() === owner
}
