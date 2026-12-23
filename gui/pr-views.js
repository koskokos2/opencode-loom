const { savedValue } = require("./stores")

/** @typedef {{key:string,query:string,sources:string[],sort:string,collapsed:string[],top:number,anchor?:string,width?:number,selected?:import("./pr-dashboard-model").Ref}} QueueView */
/** @param {WindowContext} ctx */
function panelViews(ctx) {
  const saved = savedValue(ctx.services.Store, "prQueueViews", { list: /** @type {QueueView[]} */ ([]) })
  /** @type {Map<string,{view:QueueView,changes:Partial<QueueView>}>} */
  const edits = new Map()
  /** @type {TaskHandle|undefined} */
  let timer
  /** @param {string} session */
  function get(session) {
    return edits.get(session)?.view || saved.Get().list.find((item) => item.key === session)
  }
  function flush() {
    timer?.cancel()
    timer = undefined
    if (!edits.size) return
    const latest = saved.Get().list
    const kept = latest.filter((item) => !edits.has(item.key))
    for (const { view, changes } of edits.values()) {
      const previous = latest.find((item) => item.key === view.key)
      kept.push(previous ? { ...previous, ...changes } : view)
    }
    saved.Set({ list: kept.slice(-400) })
    edits.clear()
  }
  ctx.Disposing.Connect(flush)
  /** @param {QueueView} view @param {Partial<QueueView>} patch */
  function save(view, patch) {
    edits.set(view.key, { view: { ...view }, changes: { ...edits.get(view.key)?.changes, ...patch } })
    timer?.cancel()
    timer = task.delay(0.4, () => {
      timer = undefined
      flush()
    })
  }
  return { get, save }
}
module.exports = { panelViews }
