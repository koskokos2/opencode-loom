const { prKey, prQueue, readiness, clusterByTicket, matchesQueue } = require("./generated/pr-queue")
const { panelRoute } = require("./panel-history")

/** @typedef {{repo:string,number:number}} Ref */
/** @param {unknown} item @returns {item is Ref} */
function valid(item) {
  if (
    !item ||
    typeof item !== "object" ||
    !("repo" in item) ||
    !("number" in item) ||
    typeof item.repo !== "string" ||
    typeof item.number !== "number" ||
    !Number.isSafeInteger(item.number) ||
    item.number < 1
  )
    return false
  return !!panelRoute(`pr/${item.repo}/${item.number}`)
}
/** @param {string} text */
function pasted(text) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#][^\s]*)?$/i.exec(text.trim())
  if (!match) return
  const ref = { repo: match[1], number: Number(match[2]) }
  if (valid(ref)) return ref
}
/** @param {Ref} ref */
function instance(ref) {
  return `pr/${ref.repo.toLowerCase()}/${ref.number}`
}
/** @param {QueueItem} row @param {string} [unread] */
function lane(row, unread) {
  const { pr } = row
  const status = readiness(pr, !!unread)
  if (
    row.sources.has("requested") ||
    pr.waiting ||
    (!pr.byOthers && (status === "attention" || status === "unresolved" || pr.mergeState === "BEHIND"))
  )
    return "needs"
  if (pr.state === "draft") return "draft"
  return !pr.byOthers && status === "ready" ? "ready" : "waiting"
}
/** @param {BranchPr} pr @param {boolean} [requested] @param {string} [unread] */
function facts(pr, requested, unread) {
  return [
    requested ? "Review requested" : "",
    unread || "",
    pr.state === "merged" ? "Merged" : "",
    pr.state === "draft" ? "Draft" : "",
    pr.review === "CHANGES_REQUESTED"
      ? "Changes requested"
      : pr.review === "APPROVED"
        ? (pr.approvals || 0) > 1
          ? `${pr.approvals} approvals`
          : "Approved"
        : pr.review === "REVIEW_REQUIRED"
          ? "Review required"
          : "",
    pr.checks === "FAILURE" || pr.checks === "ERROR"
      ? "Checks failed"
      : pr.checks === "PENDING" || pr.checks === "EXPECTED"
        ? "Checks running"
        : pr.checks === "SUCCESS"
          ? "Checks passed"
          : "",
    pr.mergeState === "DIRTY" ? "Conflicts" : pr.mergeState === "BEHIND" ? "Behind base" : "",
    readiness(pr, !!unread) === "ready"
      ? "Ready to merge"
      : pr.mergeState === "BLOCKED" && pr.review !== "REVIEW_REQUIRED"
        ? "Blocked"
        : "",
    pr.waiting ? `${pr.waiting} waiting` : "",
  ].filter(Boolean)
}
/** @param {BranchPr} pr @param {string} unread */
function dot(pr, unread) {
  if (pr.state !== "open") return
  if (pr.byOthers)
    return pr.review === "CHANGES_REQUESTED" ? "status-danger" : pr.review === "APPROVED" ? "status-success" : undefined
  switch (readiness(pr, !!unread)) {
    case "attention":
      return "status-danger"
    case "unresolved":
      return "status-info"
    case "running":
    case "waiting":
      return "status-warning"
    case "ready":
      return "status-success"
    case undefined:
      return
  }
}
const groups = { needs: "Needs you", ready: "Ready to merge", waiting: "Waiting", draft: "Draft" }
/** @type {Record<string,string>} */
const sorts = { priority: "Priority", latest: "Newest", oldest: "Oldest" }
/** @typedef {{kind:"heading",key:string,title:string,count:number}|{kind:"pr",key:string,row:QueueItem,ticket?:import("../src/rpc/linear-types").SprintTicket}} Entry */
/** @param {QueueItem[]} rows @param {string} sort @param {string[]} collapsed @param {(pr:BranchPr)=>string} [unread] */
function organize(rows, sort, collapsed, unread) {
  /** @type {Entry[]} */
  const entries = []
  /** @param {QueueItem[]} items */
  function append(items) {
    for (const cluster of clusterByTicket(items)) {
      cluster.rows.forEach((row, i) =>
        entries.push({ kind: "pr", key: row.key, row, ticket: i === 0 ? cluster.ticket : undefined }),
      )
    }
  }
  if (sort === "priority") {
    const lanes = rows.map((row) => lane(row, unread?.(row.pr)))
    for (const [key, title] of Object.entries(groups)) {
      const list = rows.filter((_, index) => lanes[index] === key)
      if (!list.length) continue
      entries.push({ kind: "heading", key, title, count: list.length })
      if (!collapsed.includes(key)) append(list)
    }
  } else
    append(sort === "oldest" ? rows.slice().sort((a, b) => (a.updated || Infinity) - (b.updated || Infinity)) : rows)
  return entries
}
/** @param {TreeData} data @param {PullRequests|undefined} lists @param {Sprint|undefined} sprint */
function queue(data, lists, sprint) {
  data.groups()
  const hidden = data.prefs.options().hidden
  const activity = Array.from(data.prs, ([directory, pr]) => ({ directory, pr })).filter(
    ({ directory }) => !hidden.has(directory),
  )
  return prQueue(lists, activity, sprint?.tickets || []).filter((row) => valid(row.pr))
}
// A pasted link may open outside the chosen sources. Its badges still
// count only the sources that actually contain the matching PR.
/** @param {QueueItem[]} rows @param {string[]} sources @param {string} query @param {boolean} [totals] */
function matchingQueue(rows, sources, query, totals = false) {
  const link = pasted(query)
  const key = link && prKey(link)
  /** @type {Map<string,number>} */
  const counts = new Map()
  const matches = []
  for (const row of rows) {
    const match = key ? row.key === key : matchesQueue(row, query)
    if (!match && !totals) continue
    let selected = false
    for (const source of row.sources) {
      counts.set(source, (counts.get(source) || 0) + 1)
      if (sources.includes(source)) selected = true
    }
    if (match && (key || selected)) matches.push(row)
  }
  return { rows: matches, counts, link }
}
module.exports = { valid, pasted, instance, lane, facts, dot, sorts, organize, queue, matchingQueue }
