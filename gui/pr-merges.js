const { prKey } = require("./generated/pr-queue")
const { t } = require("./pr-parts")
const { onLocalConnection } = require("./server-events")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("../src/rpc/github-types").PendingMerge|"merged"|"failed"} State */
/** @typedef {{key:string,pr:BranchPr,state:State,at:number,viewer:string}} Entry */
/** @param {State} state @param {number} number */
const mergeLabel = (state, number) => t(state === "merged" ? "pr.mergedToast" : `pr.merge.${state}`, { number })
/** @param {Entry} item @param {Detail} pr @param {number} now @returns {State} */
function outcome(item, pr, now) {
  if (item.state === "merged") return item.state
  if (pr.state === "MERGED") return "merged"
  if (pr.state === "CLOSED") return "failed"
  // Auto-merge and a queue can carry on after a push.
  if (pr.merge?.pending) return pr.merge.pending
  if (!pr.headSha) return item.state
  if (pr.headSha !== item.pr.headSha) return "failed"
  // GitHub stopped reporting the merge.
  if ((item.state === "queued" || item.state === "auto") && now - item.at > 120000) return "pending"
  return item.state
}
/** @param {WindowContext} ctx @param {Rpc} rpc @param {()=>void} notify */
function mergeTracker(ctx, rpc, notify) {
  const { System, Toast } = ctx.services
  /** @type {Entry[]} */
  let list = []
  let closed = false
  const checking = new Set()
  /** @param {import("./pr-dashboard-model").Ref} ref */
  const find = (ref) => list.find((row) => row.key === prKey(ref))
  /** @param {Detail} detail @param {State} state */
  function record(detail, state) {
    if (closed || !detail.viewer) return
    const { repo, number, headSha, branch, title, url, base } = detail
    const key = prKey(detail)
    /** @type {BranchPr} */
    const pr = { repo, number, headSha, branch, title, url, base, state: state === "merged" ? "merged" : "open" }
    list = [{ key, pr, state, at: System.Now(), viewer: detail.viewer }, ...list.filter((r) => r.key !== key)].slice(
      0,
      30,
    )
    notify()
  }
  /** @param {Detail} pr */
  function observe(pr) {
    const item = find(pr)
    if (!item || closed) return
    const reopened = item.state === "merged" && pr.state === "OPEN" && pr.headSha !== item.pr.headSha
    if (reopened || item.viewer !== pr.viewer) {
      list = list.filter((row) => row !== item)
      notify()
      return
    }
    const next = outcome(item, pr, System.Now())
    if (next === item.state) return
    record({ ...pr, headSha: item.pr.headSha || pr.headSha }, next)
    Toast.Show({ title: mergeLabel(next, item.pr.number), description: item.key })
  }
  async function refresh() {
    for (const item of list) {
      if (closed || item.state === "merged" || checking.has(item.key)) continue
      checking.add(item.key)
      try {
        const result = await rpc("githubPullRequest", { repo: item.pr.repo, number: item.pr.number })
        if (result.status === "ok" && result.pr && find(result.pr) === item) observe(result.pr)
      } catch {
        // Keep pending status on transport failures.
      } finally {
        checking.delete(item.key)
      }
    }
  }
  ctx.Disposing.Connect(() => {
    closed = true
    list = []
  })
  onLocalConnection(ctx, (connected) => {
    if (!connected) list = []
  })
  return { record, observe, refresh, find, list: () => list }
}
module.exports = { mergeTracker, outcome, mergeLabel }
