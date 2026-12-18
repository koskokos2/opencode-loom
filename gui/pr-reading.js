const { savedValue } = require("./stores")
const { threadWaitsForViewer, STARTED_SKEW_MS } = require("./generated/threads")
const tabs = ["Threads", "Conversation", "Checks", "Description"]
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {Detail["threads"][number]} Thread */
/** @typedef {{key:string,pr:string,tab:string,spots:unknown[]}} Saved */
/** @param {WindowContext} ctx */
function readingViews(ctx) {
  const store = savedValue(ctx.services.Store, "prTabViews", { list: /** @type {Saved[]} */ ([]) })
  /** @type {Map<string,ReturnType<typeof threadState>>} */
  const views = new Map()
  /** @param {string} session @param {string} surface @param {string} pr */
  function get(session, surface, pr) {
    const key = `${session}\n${ctx.id}:${surface === "queue" ? "prs" : surface}`
    const id = key + "\n" + pr
    const saved = store.Get().list.find((row) => row.key === key && row.pr.toLowerCase() === pr)
    const tab = tabs.find((name) => name.toLowerCase() === saved?.tab) || "Description"
    let threads = views.get(id)
    if (!threads) {
      threads = threadState(ctx.services.System.Now())
      if (views.size >= 100) views.delete(views.keys().next().value || "")
      views.set(id, threads)
    }
    /** @param {string} name */
    function select(name) {
      const latest = store.Get().list
      const spots = latest.find((row) => row.key === key && row.pr.toLowerCase() === pr)?.spots || []
      store.Set({
        list: [...latest.filter((row) => row.key !== key), { key, pr, tab: name.toLowerCase(), spots }].slice(-400),
      })
    }
    return { tab, threads, select }
  }
  return get
}
/** @param {number} since */
function threadState(since) {
  /** @type {Set<string>|undefined} */
  let shown
  /** @type {Set<string>|undefined} */
  let known
  /** @type {Set<string>} */
  const stay = new Set()
  /** @type {Set<string>} */
  const folded = new Set()
  /** @param {Detail} pr */
  function rows(pr) {
    const groups = shown || new Set(pr.viewerIsAuthor ? ["you"] : ["you", "others"])
    const counts = { you: 0, others: 0, resolved: 0 }
    const visible = pr.threads.filter((t) => {
      const group = t.resolved ? "resolved" : threadWaitsForViewer(pr, t) ? "you" : "others"
      counts[group]++
      const first = t.comments.at(0)
      const started =
        known &&
        !known.has(t.id) &&
        pr.viewer &&
        first?.author === pr.viewer &&
        first.created >= since - STARTED_SKEW_MS
      return groups.has(group) || stay.has(t.id) || started
    })
    known = new Set(pr.threads.map((t) => t.id))
    stay.clear()
    for (const t of visible) stay.add(t.id)
    /** @param {string} group */
    function toggle(group) {
      shown = new Set(groups)
      if (!shown.delete(group)) shown.add(group)
      stay.clear()
    }
    return { visible, counts, groups, toggle }
  }
  return { rows, folded }
}
module.exports = { readingViews, threadState, tabs }
