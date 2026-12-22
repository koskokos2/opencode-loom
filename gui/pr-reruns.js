const { prKey } = require("./generated/pr-queue")
const { unreportedJobs, withRequestedReruns } = require("./generated/rerun-requests")
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {import("./generated/rerun-requests").RerunRequest} Request */

// Seconds between reads while GitHub hasn't listed re-run jobs yet. The regular refresh takes over after.
const FOLLOW_UP = [2, 3, 5, 8, 12]

/** Shows re-run jobs as pending until GitHub reports them, reading the PR again a few times meanwhile.
 * @param {(key:string)=>Detail|undefined} shown The PR as last read. @param {(pr:Detail)=>Promise<void>} load
 * @param {()=>void} change */
function rerunWatch(shown, load, change) {
  /** @type {Request[]} */
  let requests = []
  /** @param {Request} request */
  function drop(request) {
    requests = requests.filter((item) => item !== request)
    change()
  }
  /** @param {Request} request @param {number} step */
  function follow(request, step) {
    const waiting = () => {
      const pr = shown(request.pr)
      return pr && unreportedJobs(pr.checkItems, [request]).length ? pr : undefined
    }
    if (step >= FOLLOW_UP.length || !waiting()) return drop(request)
    task.delay(FOLLOW_UP[step], async () => {
      const pr = waiting()
      if (pr) await load(pr)
      follow(request, step + 1)
    })
  }
  return {
    /** @param {Detail} pr @param {Request["jobs"]} jobs */
    started(pr, jobs) {
      if (!jobs.length) return
      const request = { pr: prKey(pr), jobs }
      requests.push(request)
      follow(request, 0)
    },
    /** @template {Detail|undefined} T @param {T} pr @returns {T} */
    apply(pr) {
      const own = pr ? requests.filter((request) => request.pr === prKey(pr)) : []
      return pr && own.length ? { ...pr, checkItems: withRequestedReruns(pr.checkItems, own) } : pr
    },
  }
}
module.exports = { rerunWatch }
