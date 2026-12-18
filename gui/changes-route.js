// Folder actions should always show the current working copy. Opening the
// panel directly instead restores the session's last comparison.
/** @param {WindowContext} ctx @param {(directory:string)=>string|undefined} unused */
function changesRoute(ctx, unused) {
  const { Dialog, Sessions, Server, Layout, Tabs, Toast } = ctx.services
  /** @type {{sessionId:string,directory:string}|undefined} */
  let target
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
        const response = await Server.RequestAsync(
          "POST",
          "/api/session",
          { location: { directory } },
          { server: "local" },
        )
        /** @type {unknown} */
        const result = response.json
        if (
          !response.ok ||
          !result ||
          typeof result !== "object" ||
          !("data" in result) ||
          !result.data ||
          typeof result.data !== "object" ||
          !("id" in result.data) ||
          typeof result.data.id !== "string"
        )
          throw new Error("Session unavailable")
        if (disposed || Sessions.Routed()?.id !== here?.id) return
        sessionId = result.data.id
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
    working,
    restore: (/** @type {string} */ directory) => working(directory, undefined, true),
    take,
    onOpen: (/** @type {()=>void} */ fn) => {
      notify = fn
    },
  }
}
module.exports = { changesRoute }
