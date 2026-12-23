const { t } = require("./pr-parts")
/** @typedef {{id:string,number:number,headSha:string}} Revision */
/** @typedef {"loading"|"failed"|"shown"} DiffState */
/** What was looked at in a window: `read` has the commit each PR was at when the panel first read it, by PR id, and
 * `diffs` how loading each full diff went. A diff goes by PR number and last commit, which survive a rename of the
 * repository, unlike its name. @typedef {{read:Map<string,string>,diffs:Map<string,"failed"|"shown">}} Looked */

/** The PR panel and the diff tabs fill it together. @type {WeakMap<WindowContext,Looked>} */
const windows = new WeakMap()
/** @param {WindowContext} ctx */
function lookedAt(ctx) {
  const known = windows.get(ctx)
  if (known) return known
  /** @type {Looked} */
  const looked = { read: new Map(), diffs: new Map() }
  windows.set(ctx, looked)
  return looked
}
/** @template V @param {Map<string,V>} map @param {string} key @param {V} value @param {number} most */
function keep(map, key, value, most) {
  map.delete(key)
  map.set(key, value)
  if (map.size > most) map.delete(map.keys().next().value ?? "")
}
/** @param {Pick<Revision,"number"|"headSha">} pr */
const diffKey = (pr) => `${pr.number}@${pr.headSha}`
/** How showing all of a PR's changes up to `headSha` went. One that was on screen stays looked at.
 * @param {WindowContext} ctx @param {Pick<Revision,"number"|"headSha">} pr @param {DiffState} state */
function markDiff(ctx, pr, state) {
  const { diffs } = lookedAt(ctx)
  const key = diffKey(pr)
  if (diffs.get(key) === "shown") state = "shown"
  if (state === "loading") diffs.delete(key)
  else keep(diffs, key, state, 500)
}

/** Remembers the commits of each PR you looked at, so an approval can't cover commits that arrived since.
 * @param {WindowContext} ctx @param {(pr:import("./pr-history").Detail)=>void} openDiff */
function reviewedRevisions(ctx, openDiff) {
  const { Toast, Sessions } = ctx.services
  const { read, diffs } = lookedAt(ctx)
  /** Reading the PR counts for the commits it had then. Later ones count once their diff is on screen.
   * @param {Revision} pr */
  function look(pr) {
    if (pr.headSha) keep(read, pr.id, read.get(pr.id) ?? pr.headSha, 200)
  }
  /** Stops a review of commits that weren't looked at, and offers their diff. If that couldn't be loaded, `proceed`
   * is offered too. @param {import("./pr-history").Detail} pr @param {()=>void} proceed */
  function outdated(pr, proceed) {
    const diff = diffs.get(diffKey(pr))
    if (read.get(pr.id) === pr.headSha || diff === "shown") return false
    const session = Sessions.Routed()?.id
    /** @param {()=>void} run */
    const here = (run) => () => {
      if (Sessions.Routed()?.id === session) run()
    }
    const failed = diff === "failed"
    const sha = pr.headSha.slice(0, 7)
    Toast.Show({
      variant: "error",
      title: t("pr.changed"),
      description: failed
        ? `The diff up to commit ${sha} couldn't be loaded. Try it again, or review ${sha} without seeing it here.`
        : t("pr.changedDescription"),
      actions: [
        { label: t("pr.reviewChanges"), run: here(() => openDiff(pr)) },
        ...(failed
          ? [{ label: "Review anyway", variant: /** @type {const} */ ("secondary"), run: here(proceed) }]
          : []),
      ],
    })
    return true
  }
  return { look, outdated }
}
module.exports = { reviewedRevisions, markDiff }
