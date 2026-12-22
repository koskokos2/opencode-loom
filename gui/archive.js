const { byStatus } = require("./session-order")

// Desktop's own archive closes the tab first, so its event can arrive after
// the window has moved on from the session.
const CLOSED_TAB_MS = 3000

/** @param {WindowContext} ctx @param {TreeData} data */
function createArchive(ctx, data) {
  const { Server, Sessions, System, Tabs, Toast } = ctx.services
  /** Most recent first. @type {string[]} */
  let visited = []
  /** @type {string|undefined} */
  let shown
  /** @type {{from:string|undefined,visited:string[],at:number}|undefined} */
  let left
  function current() {
    const session = Sessions.Routed()
    return session?.serverId === "local" ? session.id : undefined
  }
  function remember() {
    const id = current()
    if (id === shown) return
    left = { from: shown, visited, at: System.Now() }
    shown = id
    if (id) visited = [id, ...visited.filter((other) => other !== id)].slice(0, 50)
  }
  remember()
  Sessions.RoutedChanged.Connect(remember)

  // Work out where to go while the session is still listed.
  /** @param {string} id @param {string[]} [recent] */
  function next(id, recent = visited) {
    const mode = data.prefs.afterArchive.Get().go
    const found = data.find(id)
    if (mode === "stay" || !found) return
    const listed = new Set(data.index.list().map((s) => s.id))
    const previous = mode === "previous" && recent.find((other) => other !== id && listed.has(other))
    const items = found.group.items.filter((item) => !item.draft)
    const rows = data.prefs.options().byStatus ? byStatus(items, data.unread(), data.held()) : items
    const i = rows.findIndex((item) => item.id === id)
    const target = previous || (i < 0 ? rows.at(0)?.id : rows[i + 1]?.id || rows[i - 1]?.id)
    return () => {
      if (target) Tabs.Open({ server: "local", sessionId: target })
      else Tabs.Open({ server: "local", directory: found.group.path })
    }
  }
  Server.OnEvent("session.archived", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (!payload || typeof payload !== "object" || !("sessionID" in payload)) return
    const id = payload.sessionID
    if (typeof id !== "string" || data.archiving.delete(id)) return
    if (id === current()) return next(id)?.()
    // Desktop can leave the session before it reports the new route.
    remember()
    if (left?.from === id && System.Now() - left.at < CLOSED_TAB_MS) next(id, left.visited)?.()
  })

  /** @param {string} path @param {string} id @param {boolean} reopen */
  async function undo(path, id, reopen) {
    try {
      const response = await Server.RequestAsync("PATCH", path, { archived: false }, { server: "local" })
      if (!response.ok) throw new Error()
      data.index.refresh()
      if (reopen) Tabs.Open({ server: "local", sessionId: id })
    } catch {
      Toast.Error("Could not unarchive session")
    }
  }
  /** @param {Item} item @param {string} path */
  return async function archive({ id, title }, path) {
    const leave = current() === id ? next(id) : undefined
    const reopen = Tabs.List().some((tab) => tab.server === "local" && tab.sessionId === id)
    data.archiving.add(id)
    const response = await Server.RequestAsync("PATCH", path, { archived: true }, { server: "local" })
    if (!response.ok) {
      data.archiving.delete(id)
      throw new Error("Could not update the session")
    }
    if (!current() || current() === id) leave?.()
    Toast.Show({
      title: "Archived " + title,
      actions: [{ label: "Undo", run: () => void undo(path, id, reopen) }],
    })
  }
}
module.exports = { createArchive }
