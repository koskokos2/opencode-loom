const { savedValue } = require("./stores")
const { scrollMemory } = require("./pr-scroll")
const { threadWaitsForViewer, STARTED_SKEW_MS } = require("./generated/threads")
const tabs = ["Threads", "Conversation", "Checks", "Description"]
/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {Detail["threads"][number]} Thread */
/** @typedef {{key:string,pr:string,tab:string,spots:unknown[]}} Saved */
/** @param {WindowContext} ctx */
function readingViews(ctx) {
  const store = savedValue(ctx.services.Store, "prTabViews", { list: /** @type {Saved[]} */ ([]) })
  const memory = scrollMemory(ctx, store)
  /** @type {Map<string,ReturnType<typeof memory.position>>} */
  const positions = new Map()
  /** @type {Map<string,{threads:ReturnType<typeof threadState>,reviewers:{expanded:boolean},checks:{passed:boolean},openRead:Set<string>}>} */
  const views = new Map()
  /** @param {string} session @param {string} surface @param {string} pr */
  function get(session, surface, pr) {
    // A standalone tab already includes the repository and PR in its ID.
    // The queue reuses one panel for every preview. Retain its legacy entry
    // until this specific PR saves a new position.
    const panel = `${session}\n${ctx.id}:${surface === "queue" ? "prs" : surface}`
    const key = surface === "queue" ? `${panel}\n${pr}` : panel
    const find = () => {
      const list = store.Get().list
      return (
        list.find((row) => row.key === key && row.pr.toLowerCase() === pr) ??
        (surface === "queue" ? list.find((row) => row.key === panel && row.pr.toLowerCase() === pr) : undefined)
      )
    }
    const saved = find()
    const tab = tabs.find((name) => name.toLowerCase() === saved?.tab) || "Threads"
    let state = views.get(key)
    if (!state) {
      state = {
        threads: threadState(ctx.services.System.Now()),
        reviewers: { expanded: false },
        checks: { passed: false },
        openRead: new Set(),
      }
      if (views.size >= 100) views.delete(views.keys().next().value || "")
      views.set(key, state)
    }
    /** @param {string} name */
    function select(name) {
      memory.flush()
      const latest = store.Get().list
      const spots = find()?.spots || []
      store.Set({
        list: [...latest.filter((row) => row.key !== key), { key, pr, tab: name.toLowerCase(), spots }].slice(-400),
      })
    }
    const section = key + "\n" + tab
    let position = positions.get(section)
    if (!position) {
      position = memory.position(key, pr, tab.toLowerCase(), saved?.spots || [])
      if (positions.size >= 400) positions.delete(positions.keys().next().value || "")
      positions.set(section, position)
    }
    return { tab, ...state, select, position }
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
  // A thread folds when it is resolved unless the reader toggled it.
  /** @type {Map<string,boolean>} */
  const overrides = new Map()
  /** @param {Thread} t */
  const folded = (t) => overrides.get(t.id) ?? t.resolved === true
  /** @param {Thread} t */
  const fold = (t) => overrides.set(t.id, !folded(t))
  // The file the reader last opened from a thread or the files rail.
  const file = { path: "" }
  /** @param {Detail} pr */
  function rows(pr) {
    const groups = shown || new Set(pr.viewerIsAuthor ? ["you"] : ["you", "others"])
    const counts = { you: 0, others: 0, resolved: 0 }
    // Threads on one file stay together, in the order each file first appears.
    /** @type {Map<string,number>} */
    const order = new Map()
    for (const t of pr.threads) if (!order.has(t.path)) order.set(t.path, order.size)
    const sorted = [...pr.threads].sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0))
    const visible = sorted.filter((t) => {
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
  return { rows, folded, fold, file }
}
module.exports = { readingViews, threadState, tabs }
