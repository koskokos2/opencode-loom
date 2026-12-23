// Keep Git refreshes independent of GitHub latency. Coalesce changes while
// gh is busy and never publish a result against a different checkout.
/** @param {Rpc} rpc @param {Map<string,GitState>} git @param {Snapshot["prs"]} saved @param {()=>void} invalidate @param {()=>number} now */
function branchPrs(rpc, git, saved, invalidate, now) {
  /** @type {Map<string,BranchPr>} */
  const byPath = new Map()
  for (const { directory, ...pr } of saved) if (git.get(directory)?.branch === pr.branch) byPath.set(directory, pr)
  let signature = ""
  let loaded = 0
  let revision = 0
  let busy = false
  let disposed = false
  let unavailable = false
  /** @type {((rows:BranchPr[])=>void)|undefined} */
  let onResult
  /** @type {TaskHandle|undefined} */
  let timer
  function dispose() {
    disposed = true
    revision++
    timer?.cancel()
  }
  /** @param {boolean} [force] */
  function refresh(force = false) {
    if (disposed) return
    for (const [path, pr] of byPath) if (git.get(path)?.branch !== pr.branch) byPath.delete(path)
    const folders = Array.from(git.values()).flatMap(({ directory, branch }) => (branch ? [{ directory, branch }] : []))
    // Selective Git updates reinsert the current folder at the end of the map.
    folders.sort((a, b) => a.directory.localeCompare(b.directory))
    const next = JSON.stringify(folders)
    // Signing in to gh or installing it sends no event, so an unavailable gh is tried again each minute too.
    if (!force && (unavailable || next === signature) && (busy || timer || now() - loaded < 60000)) return
    signature = next
    unavailable = false
    revision++
    if (busy) return
    timer?.cancel()
    timer = undefined
    if (!folders.length) return
    timer = task.delay(0.35, () => {
      timer = undefined
      void load(folders, revision)
    })
  }
  /** @param {{directory:string;branch:string}[]} folders @param {number} token */
  async function load(folders, token) {
    busy = true
    try {
      /** @type {Map<string,BranchPr>} */
      const next = new Map()
      for (let i = 0; i < folders.length; i += 100) {
        const batch = folders.slice(i, i + 100)
        const result = await rpc("githubBranchPullRequests", { folders: batch })
        if (token !== revision) return
        if (result.status === "error") return
        if (result.status !== "ok") {
          unavailable = true
          next.clear()
          break
        }
        for (const { directory, branch } of batch) {
          if (!Object.hasOwn(result.prs, directory)) continue
          const pr = result.prs[directory]
          if (pr.branch === branch && git.get(directory)?.branch === branch) next.set(directory, pr)
        }
      }
      byPath.clear()
      for (const [path, pr] of next) byPath.set(path, pr)
      onResult?.(Array.from(next.values()))
      invalidate()
    } catch {
      // Keep the last matching snapshot on transient server failures.
    } finally {
      busy = false
      if (!disposed) loaded = now()
      if (!disposed && token !== revision) refresh(true)
    }
  }
  /** Shows what the PR panel just read on the folders with that PR, ahead of the next refresh.
   * @param {import("./pr-history").Detail} pr @param {number} waiting */
  function apply(pr, waiting) {
    /** @type {BranchPr["state"]} */
    const state = pr.state === "MERGED" ? "merged" : pr.draft ? "draft" : "open"
    const approvals = pr.reviewers.filter((r) => r.state === "approved").length
    const { review, checks, mergeState, title } = pr
    const moreThreads = !!pr.missing?.threads || undefined
    let applied = false
    for (const [path, old] of byPath) {
      if (old.number !== pr.number || old.repo.toLowerCase() !== pr.repo.toLowerCase()) continue
      if (pr.state === "CLOSED") byPath.delete(path)
      else {
        const known = { ...old, waiting: old.waiting || 0, approvals: old.approvals || 0 }
        const next = { ...known, state, waiting, moreThreads, review, checks, mergeState, approvals, title }
        if (JSON.stringify(next) === JSON.stringify(known)) continue
        byPath.set(path, next)
      }
      applied = true
    }
    if (!applied) return
    // A refresh already under way may have been answered before this read.
    if (busy) revision++
    invalidate()
  }
  return {
    byPath,
    apply,
    refresh,
    dispose,
    onBranchPrs: (/** @type {(rows:BranchPr[])=>void} */ callback) => {
      onResult = callback
    },
    snapshot: () => Array.from(byPath, ([directory, pr]) => ({ directory, ...pr })),
  }
}
module.exports = { branchPrs }
