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
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#][^\s]*)?$/i.exec(
    text.trim(),
  )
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
/** @typedef {{label:string,tone:"good"|"bad"|"wait"|"new"|"neutral"}} Fact */
/** @param {BranchPr} pr @param {boolean} [requested] @param {string} [unread] @returns {Fact[]} */
function factRows(pr, requested, unread) {
  /** @type {Fact[]} */
  const rows = []
  /** @param {string} label @param {Fact["tone"]} [tone] */
  const add = (label, tone = "neutral") => rows.push({ label, tone })
  if (requested) add("Review requested", "new")
  if (unread && pr.state !== "merged") add(unread, "new")
  if (pr.state === "merged") add("Merged")
  if (pr.state === "draft") add("Draft")
  // Reviews and checks say little about a PR that is merged or still a draft.
  if (pr.state !== "open") return rows
  if (pr.review === "CHANGES_REQUESTED") add("Changes requested", "bad")
  if (pr.review === "APPROVED") add((pr.approvals || 0) > 1 ? `${pr.approvals} approvals` : "Approved", "good")
  if (pr.review === "REVIEW_REQUIRED") add("Review required")
  if (pr.checks === "FAILURE" || pr.checks === "ERROR") add("Checks failed", "bad")
  if (pr.checks === "PENDING" || pr.checks === "EXPECTED") add("Checks running", "wait")
  if (pr.checks === "SUCCESS") add("Checks passed", "good")
  if (pr.mergeState === "DIRTY") add("Conflicts", "bad")
  if (pr.mergeState === "BEHIND") add("Behind base, blocks merging")
  if ((pr.mergeState === "CLEAN" || pr.mergeState === "HAS_HOOKS") && !pr.moreThreads) add("Ready to merge", "good")
  // GitHub doesn't say which rule blocks, so that shows only when nothing else accounts for it.
  const explained =
    pr.review === "REVIEW_REQUIRED" ||
    pr.review === "CHANGES_REQUESTED" ||
    (!!pr.checks && pr.checks !== "SUCCESS") ||
    !!pr.waiting
  if (pr.mergeState === "BLOCKED" && !explained) add("Blocked")
  if (pr.waiting) add(`${pr.waiting} waiting`, "new")
  return rows
}
/** @param {BranchPr} pr @param {boolean} [requested] @param {string} [unread] */
const facts = (pr, requested, unread) => factRows(pr, requested, unread).map((fact) => fact.label)
/** Someone else's PR shows only its review in lists. A folder with it checked out shows everything.
 * @param {BranchPr} pr @param {string} unread @param {boolean} [folder] */
function dot(pr, unread, folder = false) {
  if (pr.state !== "open") return
  if (pr.byOthers && !folder)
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
module.exports = { factRows, valid, pasted, instance, lane, facts, dot, sorts, organize, queue, matchingQueue }
