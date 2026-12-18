const { newSession } = require("./local-session")
const { diffInstance } = require("./panel-history")
// Folder actions should always show the current working copy. Opening the
// panel directly instead restores the session's last comparison.
/** @param {WindowContext} ctx @param {(directory:string)=>string|undefined} unused */
function changesRoute(ctx, unused) {
  const { Dialog, Sessions, Server, Layout, Tabs, Toast } = ctx.services
  /** @type {{sessionId:string,directory:string}|undefined} */
  let target
  /** @type {{sessionId:string,tab:string,spot:import("../src/changes-panel/page-state").PageSpot}|undefined} */
  let jump
  /** @param {import("./pr-dashboard-model").Ref} pr @param {import("../src/rpc/github-types").ReviewThread} thread */
  function reveal(pr, thread) {
    const session = Sessions.Routed()
    if (session?.serverId !== "local") return
    const tab = diffInstance(pr)
    const line = thread.startLine || thread.line
    /** @type {import("../src/changes-panel/page-state").PageSpot} */
    const spot = { view: `pr:${pr.repo.toLowerCase()}#${pr.number}`, path: thread.path, offset: 0, top: 0 }
    if (!thread.outdated && line > 0) {
      // Outside the signed text hash range: place by line number alone.
      spot.line = thread.leftSide
        ? { kind: "del", old: line, hash: 2 ** 32 }
        : { kind: "add", new: line, hash: 2 ** 32 }
      spot.lineOffset = -60
    }
    jump = { sessionId: session.id, tab, spot }
    Layout.OpenPanel("pr", { instance: tab })
    notify?.()
  }
  /** @param {import("./changes-embed").Binding} binding */
  function pendingJump(binding) {
    return jump?.sessionId === binding.sessionId && jump.tab === binding.tab ? jump.spot : undefined
  }
  /** @type {(()=>void)|undefined} */
  let notify
  let opening = false
  let disposed = false
  const isDisposed = () => disposed
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  /** @param {string} directory @param {string} [id] @param {boolean} [restore] */
  async function working(directory, id, restore = false) {
    if (opening || isDisposed()) return
    if (Dialog.IsOpen("switcher") || Dialog.IsOpen("agent-activity")) Dialog.Close()
    const here = Sessions.Routed()
    opening = true
    try {
      let sessionId = id || (here?.serverId === "local" && here.directory === directory ? here.id : unused(directory))
      if (!sessionId) {
        sessionId = await newSession(Server, directory)
        if (disposed || Sessions.Routed()?.id !== here?.id) return
      }
      target = restore ? undefined : { sessionId, directory }
      if (here?.id !== sessionId || here.serverId !== "local") Tabs.Open({ server: "local", sessionId })
      Layout.OpenPanel("changes", { sessionId })
      notify?.()
    } catch {
      target = undefined
      if (!disposed) Toast.Error("Could not open Git changes for this folder.")
    } finally {
      opening = false
    }
  }
  /** @param {import("./changes-embed").Binding} binding */
  function take(binding) {
    if (!target || target.sessionId !== binding.sessionId || target.directory !== binding.directory) return false
    target = undefined
    return true
  }
  return {
    reveal,
    pendingJump,
    takeJump(/** @type {import("./changes-embed").Binding} */ binding) {
      const spot = pendingJump(binding)
      if (spot) jump = undefined
      return spot
    },
    working,
    restore: (/** @type {string} */ directory) => working(directory, undefined, true),
    take,
    onOpen: (/** @type {()=>void} */ fn) => {
      notify = fn
    },
  }
}
module.exports = { changesRoute }
