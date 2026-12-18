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
    if (!force && (unavailable || (next === signature && (busy || timer || now() - loaded < 60000)))) return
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
  return {
    byPath,
    refresh,
    dispose,
    onBranchPrs: (/** @type {(rows:BranchPr[])=>void} */ callback) => {
      onResult = callback
    },
    snapshot: () => Array.from(byPath, ([directory, pr]) => ({ directory, ...pr })),
  }
}
module.exports = { branchPrs }
