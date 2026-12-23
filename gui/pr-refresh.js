const { prKey } = require("./generated/pr-queue")
const FOCUS_AGE_MS = 15000
/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** Reads the open PRs in visible tabs again every 30 seconds while the window has focus, and any PR in them that has
 * grown old once focus returns.
 * @param {WindowContext} ctx @param {Map<string,import("./pr-reader").Page>} pages
 * @param {(tab:string)=>Ref|undefined} identity @param {(ref:Ref)=>void} load */
function visibleRefresh(ctx, pages, identity, load) {
  const { Layout, Sessions, System } = ctx.services
  /** @type {TaskHandle|undefined} */
  let timer
  let focused = true
  // A closed or merged PR has had its last scheduled read: the one that found it closed.
  /** @param {Ref} ref */
  function poll(ref) {
    const state = pages.get(prKey(ref))?.pr?.state
    if (!state || state === "OPEN") load(ref)
  }
  /** Back in the window, where even a closed PR may have been reopened. @param {Ref} ref */
  function revisit(ref) {
    if (System.Now() - (pages.get(prKey(ref))?.at ?? 0) >= FOCUS_AGE_MS) load(ref)
  }
  function stop() {
    timer?.cancel()
    timer = undefined
  }
  function schedule() {
    if (focused)
      timer ??= task.delay(30, () => {
        // Desktop ends a task that cancels itself, with the reads and timers it started.
        timer = undefined
        now()
      })
  }
  function now(read = poll) {
    stop()
    const session = Sessions.Routed()
    if (session?.serverId !== "local") return
    const prefix = ctx.id + ":pr/"
    for (const key of Layout.StoredPanels(session.id)) {
      if (!key.startsWith(prefix)) continue
      const tab = key.slice(ctx.id.length + 1)
      const ref = identity(tab)
      if (ref && Layout.PanelState(tab, session.id) === "visible") {
        read(ref)
        schedule()
      }
    }
  }
  ctx.FocusChanged.Connect((value) => {
    focused = value
    if (value) now(revisit)
    else stop()
  })
  return { now: () => now(), schedule, stop, poll, revisit }
}
module.exports = { visibleRefresh }
