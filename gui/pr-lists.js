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

/** `message` says which of the two lists failed; its rows are then the previous ones.
 * @param {Rpc} rpc @param {string[]} directories @param {PullRequests|undefined} previous
 * @param {()=>boolean} stale @param {(lists:PullRequests,count:number)=>void} publish */
async function readQueues(rpc, directories, previous, stale, publish) {
  const replies = await Promise.allSettled([
    rpc("githubPullRequestList", { directories, only: "mine" }),
    rpc("githubPullRequestList", { directories, only: "requested" }),
  ])
  if (stale()) return
  const [mine, requested] = replies.map((reply) => (reply.status === "fulfilled" ? reply.value : undefined))
  const signedOut = [mine, requested].find((r) => r?.status === "missing" || r?.status === "logged-out")
  if (signedOut) return signedOut
  const loaded = [mine, requested].find((r) => r?.status === "ok")
  if (!loaded) {
    const failure = mine || requested
    if (failure) return failure
    throw new Error("Could not list pull requests")
  }
  const ownOk = mine?.status === "ok"
  const otherOk = requested?.status === "ok"
  const own = ownOk ? retain(mine.prs, previous?.prs || []) : previous?.prs || []
  const other = otherOk ? retain(requested.requested || [], previous?.requested || []) : previous?.requested || []
  const reason = (ownOk ? requested : mine)?.message?.split("\n")[0] || ""
  const message =
    ownOk && otherOk
      ? undefined
      : `Could not refresh ${ownOk ? "review requests" : "your pull requests"}. ${reason}`.trim()
  const notices = [ownOk ? mine.notice : previous?.notice, otherOk ? requested.notice : previous?.notice]
  const notice = [...new Set(notices.filter(Boolean))].join(" ")
  const result = { ...loaded, prs: own, requested: other, partial: false, message, notice }
  const count = own.length + other.length
  if (!count) return result
  publish({ ...result, partial: true }, count)
  const [reviews, checks] = await Promise.all([statuses(rpc, own, true, stale), statuses(rpc, other, false, stale)])
  if (stale()) return
  return { ...result, prs: own.map((pr) => fill(pr, reviews)), requested: other.map((pr) => fill(pr, checks)) }
}

/** Shows the reviews and checks already known for the same commit until fresh ones arrive.
 * @param {Sprint} sprint @param {Sprint|undefined} previous @param {PullRequests|undefined} lists @returns {Sprint} */
function keepStatuses(sprint, previous, lists) {
  const shown = [...(previous?.tickets || []).flatMap((t) => t.prs), ...(lists?.prs || []), ...(lists?.requested || [])]
  const known = new Map(shown.flatMap((pr) => (pr.review || pr.checks ? [[prKey(pr), pr]] : [])))
  return {
    ...sprint,
    tickets: sprint.tickets.map((ticket) => ({
      ...ticket,
      prs: ticket.prs.map((pr) => {
        const old = known.get(prKey(pr))
        return old && pr.state === "open" && old.headSha === pr.headSha
          ? { ...pr, review: old.review, checks: old.checks }
          : pr
      }),
    })),
  }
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
  const moreThreads = !!pr.missing?.threads || undefined
  if (pr.state !== "OPEN") return rows.filter((row) => prKey(row) !== key)
  return rows.map((row) =>
    prKey(row) === key ? { ...row, review, checks, mergeState, draft, waiting, moreThreads, updated, title } : row,
  )
}
module.exports = { readQueues, keepStatuses, sprintStatuses, patchRows }
