/** @typedef {{id:string,directory:string}} Visit */
/** @typedef {Visit & {at:number,head:string,branch:string,changes:number,pr:string,revision:string,checks:string,review:string,comments:number,waiting:number}} Point */
/** @typedef {{pr:BranchPr,count?:number}} Review */

/** @param {Point[]} list @param {Point} point */
function remember(list, point) {
  const rest = list.filter((p) => p.id !== point.id || (!point.id.startsWith("pr:") && p.directory !== point.directory))
  return [point, ...rest].slice(0, 100)
}

/** @param {Point[]} list @param {Visit} visit */
function previous(list, visit) {
  if (visit.id.startsWith("pr:")) return list.find((p) => p.id === visit.id)
  const local = list.filter((p) => p.directory === visit.directory && !p.id.startsWith("pr:"))
  return local.find((p) => p.id === visit.id) ?? local.at(0)
}

/** @param {Visit} visit @param {number} at @param {GitState|undefined} state @param {BranchPr} [branch] @param {Review} [review] @returns {Point} */
function snapshot(visit, at, state, branch, review) {
  const pr = review?.pr ?? (state?.branch === branch?.branch ? branch : undefined)
  return {
    id: visit.id,
    directory: visit.directory,
    at,
    head: (review ? pr?.headSha : state?.head) || "",
    branch: (review ? pr?.branch : state?.branch) || "",
    changes: state?.changes ?? 0,
    pr: pr ? `${pr.repo}#${pr.number}` : "",
    revision: pr?.headSha ?? "",
    checks: pr?.checks ?? "",
    review: pr?.review ?? "",
    comments: review ? (review.count ?? -1) : (pr?.othersCommentedAt ?? 0),
    waiting: pr?.waiting ?? 0,
  }
}

/** @param {Point} before @param {Point} after
 * @param {{files:{at:number,path:string}[],tests:{at:number,ok:boolean}[]}} [run] */
function changes(before, after, run) {
  const lines = []
  /** @param {{at:number}} event */
  const recent = (event) => event.at > before.at && event.at <= after.at
  const files = run?.files.filter(recent)
  const tests = run?.tests.filter(recent)
  if (files?.length) lines.push("Files reported by this agent · " + files.map((f) => f.path).join(", "))
  if (tests?.length) lines.push(`Test commands · ${tests.length} total · ${tests.filter((t) => !t.ok).length} failed`)
  /** @param {string} label @param {string|number} a @param {string|number} b */
  function delta(label, a, b) {
    if (a !== b) lines.push(`${label} · ${a === "" ? "—" : a} → ${b === "" ? "—" : b}`)
  }
  if (before.branch !== after.branch)
    delta("Branch", before.branch || before.head.slice(0, 7), after.branch || after.head.slice(0, 7))
  if (after.pr && before.pr.toLowerCase() === after.pr.toLowerCase()) {
    if (before.revision && after.revision) delta("PR head", before.revision.slice(0, 7), after.revision.slice(0, 7))
    delta("Checks", before.checks, after.checks)
    delta("Review", before.review, after.review)
    delta("Threads awaiting you", before.waiting, after.waiting)
    if (after.id.startsWith("pr:")) {
      if (before.comments >= 0 && after.comments > before.comments)
        lines.push(`New comments · ${after.comments - before.comments}`)
    } else if (after.comments > Math.max(before.comments, before.at)) lines.push("New feedback")
  } else if (after.pr) lines.push(after.pr)
  return lines
}

module.exports = { remember, previous, snapshot, changes }
