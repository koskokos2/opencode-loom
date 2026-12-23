/** Whether a checkout's repository is the PR's. A link from before a rename opens the PR under the old name, but its URL
 * always has the current one. @param {{repo:string,url:string}} pr @param {string|null|undefined} name */
function inRepo(pr, name) {
  const now = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(pr.url)?.[1]
  return !!name && [pr.repo, now].some((repo) => repo?.toLowerCase() === name.toLowerCase())
}
/** Whether a folder has a remote for the PR's repository, such as a fork's `upstream`.
 * @param {{repo:string,url:string}} pr @param {RpcResults["githubFolderRepos"]} found @param {string} directory */
function hasRepo(pr, { repos, remotes }, directory) {
  return [repos[directory], ...(remotes?.[directory] ?? [])].some((name) => inRepo(pr, name))
}
/** Whether the folder is on the PR's own branch, so a pull or push there reaches the PR. A fork's branch can share its
 * name with one of the base repository's, such as `main`: then where the local branch pushes or what it follows tells them
 * apart. Keep the same as `onPrBranch` in src/pr-panel/pr-branch.ts.
 * @param {{repo:string,url:string,branch:string,base?:string,fork?:boolean,author?:string,localBranch?:string,viewerIsAuthor?:boolean}} pr
 * @param {Pick<GitState,"branch"|"upstream"|"tracking"|"pushes"|"base">|undefined} git
 * @param {string|undefined} origin The repository of the folder's `origin`. */
function onPrBranch(pr, git, origin) {
  if (!git?.branch) return false
  if (git.branch === (pr.localBranch || (pr.fork && pr.author ? `${pr.author}/${pr.branch}` : pr.branch))) return true
  if (git.branch !== pr.branch) return false
  if (!pr.fork) return true
  const owner = pr.localBranch?.slice(0, -pr.branch.length - 1).toLowerCase()
  /** @param {string} repo @param {string|undefined} who */
  const from = (repo, who) => !!who && repo.toLowerCase().startsWith(`${who}/`)
  if (git.tracking) {
    const split = git.tracking.indexOf(":")
    const repo = git.tracking.slice(0, split)
    return git.tracking.slice(split + 1) === pr.branch && !inRepo(pr, repo) && (!owner || from(repo, owner))
  }
  const shared = pr.branch === pr.base || pr.branch === git.base
  /** @param {string} repo */
  const isFork = (repo) => !inRepo(pr, repo) && (from(repo, owner ?? pr.author?.toLowerCase()) || (!owner && !shared))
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
/** Whether the branch follows one of another name, such as the `main` it started from: its counts and a pull aren't about
 * the PR then. @param {{branch:string}} pr @param {string|undefined} upstream */
const followsOther = (pr, upstream) => !!upstream && !upstream.endsWith("/" + pr.branch)
module.exports = { followsOther, inRepo, hasRepo, onPrBranch }
