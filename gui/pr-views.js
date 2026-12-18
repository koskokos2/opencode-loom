const { savedValue } = require("./stores")

/** @typedef {{key:string,query:string,sources:string[],sort:string,collapsed:string[],top:number}} QueueView */
/** @param {WindowContext} ctx */
function panelViews(ctx) {
  const saved = savedValue(ctx.services.Store, "prQueueViews", { list: /** @type {QueueView[]} */ ([]) })
  /** @type {Map<string,QueueView>} */
  const edits = new Map()
  /** @type {TaskHandle|undefined} */
  let timer
  /** @param {string} session */
  function get(session) {
    return edits.get(session) || saved.Get().list.find((item) => item.key === session)
  }
  function flush() {
    timer?.cancel()
    timer = undefined
    if (!edits.size) return
    const kept = saved.Get().list.filter((item) => !edits.has(item.key))
    saved.Set({ list: [...kept, ...edits.values()].slice(-400) })
    edits.clear()
  }
  ctx.Disposing.Connect(flush)
  /** @param {string} session @param {string} source @param {string} query @param {boolean} [explicit] */
  function set(session, source, query, explicit = false) {
    if (!session || !source) return
    const previous = get(session)
    // Keep saved filters that the current dashboard cannot show until
    // the user explicitly chooses a different source.
    const sources = explicit || !previous ? [source] : previous.sources
    if (previous && previous.query === query && previous.sources.join() === sources.join()) return
    edits.set(session, { sort: "priority", collapsed: [], ...previous, key: session, query, sources, top: 0 })
    timer?.cancel()
    timer = task.delay(0.4, flush)
  }
  return { get, set }
}
module.exports = { panelViews }
