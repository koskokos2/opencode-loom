const { prKey } = require("./generated/pr-queue")

/** @typedef {PullRequests["prs"][number]} Item */
/** @typedef {RpcResults["githubPullRequestStatuses"]["statuses"]} Statuses */

// Only retain a previous status for the same PR at the same revision.
/** @param {Item[]} rows @param {Item[]} previous */
function retain(rows, previous) {
  const known = new Map(previous.map((pr) => [prKey(pr), pr]))
  return rows.map((pr) => {
    const old = known.get(prKey(pr))
    if (!old || old.id !== pr.id || old.headSha !== pr.headSha || old.updated !== pr.updated) return pr
    return { ...pr, review: old.review, checks: old.checks, mergeState: old.mergeState }
  })
}

/** @param {Rpc} rpc @param {Item[]} rows @param {boolean} merge */
async function statuses(rpc, rows, merge, stale = () => false) {
  const ids = [...new Set(rows.flatMap((pr) => (pr.id ? [pr.id] : [])))]
  /** @type {Statuses} */
  const found = {}
  for (let i = 0; i < ids.length; i += 100) {
    if (stale()) break
    const result = await rpc("githubPullRequestStatuses", { ids: ids.slice(i, i + 100), merge })
    if (result.status !== "ok") throw new Error(result.message || "Could not refresh pull request status")
    Object.assign(found, result.statuses)
  }
  return found
}

/** @template {Item} T @param {T} pr @param {Statuses} found */
function fill(pr, found) {
  return pr.id && Object.hasOwn(found, pr.id) ? { ...pr, ...found[pr.id] } : pr
}

/** @param {Rpc} rpc @param {string[]} directories @param {PullRequests|undefined} previous
 * @param {()=>boolean} stale @param {(lists:PullRequests,count:number)=>void} publish */
async function readQueues(rpc, directories, previous, stale, publish) {
  const [mine, requested] = await Promise.all([
    rpc("githubPullRequestList", { directories, only: "mine" }),
    rpc("githubPullRequestList", { directories, only: "requested" }),
  ])
  if (stale()) return
  const failure =
    [mine, requested].find((r) => r.status === "missing" || r.status === "logged-out") ||
    [mine, requested].find((r) => r.status !== "ok")
  if (failure) return failure
  const own = retain(mine.prs, previous?.prs || [])
  const other = retain(requested.requested || [], previous?.requested || [])
  const result = { ...mine, prs: own, requested: other, partial: false }
  const count = own.length + other.length
  if (!count) return result
  publish({ ...result, partial: true }, count)
  const [reviews, checks] = await Promise.all([statuses(rpc, own, true, stale), statuses(rpc, other, false, stale)])
  if (stale()) return
  return { ...result, prs: own.map((pr) => fill(pr, reviews)), requested: other.map((pr) => fill(pr, checks)) }
}

/** @param {Rpc} rpc @param {Sprint} sprint @param {PullRequests|undefined} lists @param {()=>boolean} stale */
async function sprintStatuses(rpc, sprint, lists, stale) {
  const known = new Map([...(lists?.prs || []), ...(lists?.requested || [])].map((pr) => [prKey(pr), pr]))
  const rows = sprint.tickets
    .flatMap((ticket) => ticket.prs)
    .filter((pr) => {
      const previous = known.get(prKey(pr))
      return pr.state === "open" && (!previous || previous.headSha !== pr.headSha)
    })
  if (!rows.length || stale()) return sprint
  const found = await statuses(rpc, rows, false, stale)
  return {
    ...sprint,
    tickets: sprint.tickets.map((ticket) => ({ ...ticket, prs: ticket.prs.map((pr) => fill(pr, found)) })),
  }
}
/** Shows what the PR panel just read in the lists, ahead of their next refresh. A closed or merged PR leaves them.
 * @template {Item} T @param {T[]} rows @param {import("./pr-history").Detail} pr @param {number} waiting */
function patchRows(rows, pr, waiting) {
  const key = prKey(pr)
  if (!rows.some((row) => prKey(row) === key)) return rows
  const { review, checks, mergeState, draft, updated, title } = pr
  if (pr.state !== "OPEN") return rows.filter((row) => prKey(row) !== key)
  return rows.map((row) =>
    prKey(row) === key ? { ...row, review, checks, mergeState, draft, waiting, updated, title } : row,
  )
}
module.exports = { readQueues, sprintStatuses, patchRows }
