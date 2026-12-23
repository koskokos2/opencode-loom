const { diffReview } = require("./changes-review")
const { prKey } = require("./generated/pr-queue")

/** @typedef {import("./changes-embed").Binding} Binding */
/** @typedef {import("./changes-source").Revision} Revision */
/** @param {{prs:Map<string,BranchPr>,git:Map<string,GitState>}} data @param {string} directory @returns {BranchPr|undefined} */
function branchPrOf(data, directory) {
  const pr = data.prs.get(directory)
  if (pr && pr.state !== "merged" && data.git.get(directory)?.branch === pr.branch) return pr
}
/** Comments on the PR of a folder's own branch and marks its files viewed, from Git changes. A PR tab's checks apply, and
 * writes need the branch's commits the page last read to be exactly the PR's diff on GitHub.
 * @param {WindowContext} ctx @param {Pick<TreeData,"prs"|"git"|"rpc">} data @param {Binding} binding
 * @param {{known:import("./changes-source").Known,afterWrite:(pr:Revision)=>void,moved:()=>void}} options */
function branchReview(ctx, data, binding, { known, afterWrite, moved }) {
  /** @type {import("./changes-review").Listed} */
  const listed = { paths: new Set() }
  /** @type {{key:string,review:Promise<ReturnType<typeof diffReview>>}|undefined} */
  let opened
  /** @param {BranchPr} pr */
  async function open(pr) {
    const ref = { repo: pr.repo, number: pr.number }
    /** @param {Revision|undefined} read */
    const same = (read) =>
      !!read && prKey(read) === prKey(pr) && read.id === pr.id && read.headSha === pr.headSha && read.base === pr.base
    const read = known(ref)?.pr
    // The branch's PR doesn't say who is signed in, which every write is checked against.
    let revision = read
    if (!same(read)) {
      const summary = await data.rpc("githubPullRequestSummary", ref).catch(() => undefined)
      if (!summary?.pr) throw Error("Loom couldn't check the pull request on GitHub.")
      revision = summary.pr
    }
    if (!revision || !same(revision)) throw Error("The pull request changed. Try again once the diff updates.")
    return diffReview(data.rpc, binding, revision, ctx, () => afterWrite(revision), { listed, moved })
  }
  /** @param {unknown} method @param {Record<string,unknown>} input @param {()=>boolean} current
   * @param {import("./changes-review").DiffPaths} [diffPaths]
   * @param {{head?:string,baseSha?:string}} [commits] What the page's list of commits runs between. */
  return async function request(method, input, current, diffPaths, commits) {
    const pr = branchPrOf(data, binding.directory)
    if (!pr?.id || !pr.headSha) throw Error("The branch has no PR.")
    const exact = !!pr.baseSha && commits?.head === pr.headSha && commits.baseSha === pr.baseSha
    if (method !== "githubViewedFiles" && !exact) throw Error("The commits on screen aren't the pull request's diff.")
    const key = [prKey(pr), pr.id, pr.headSha, pr.base].join("\n")
    if (opened?.key !== key) opened = { key, review: open(pr) }
    const mine = opened
    try {
      return await (
        await mine.review
      )(method, input, current, diffPaths)
    } catch (error) {
      // A failed read of the PR is tried again next time.
      if (opened === mine) await mine.review.catch(() => (opened = undefined))
      throw error
    }
  }
}
module.exports = { branchPrOf, branchReview }
