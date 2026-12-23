const { family } = require("./session-family")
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
  /** `shown` and the sessions above it: archiving a session also closes its subagents' pages. @type {string[]} */
  let line = []
  /** @type {{from:string[],visited:string[],at:number}|undefined} */
  let left
  function current() {
    const session = Sessions.Routed()
    return session?.serverId === "local" ? session.id : undefined
  }
  function remember() {
    const id = current()
    if (id === shown) return
    left = { from: family(Sessions, shown, line), visited, at: System.Now() }
    shown = id
    line = family(Sessions, id)
    if (id) visited = [id, ...visited.filter((other) => other !== id)].slice(0, 50)
  }
  remember()
  Sessions.RoutedChanged.Connect(remember)
  /** Whether that session or one of its subagents is on screen. @param {string} id @param {string} [page] */
  function shows(id, page = current()) {
    if (page !== shown) return family(Sessions, page).includes(id)
    line = family(Sessions, page, line)
    return line.includes(id)
  }

  /** The folders the server lists for each project whose worktrees changed. @type {Map<string,Promise<string[]|undefined>>} */
  const listed = new Map()
  /** @param {string} project */
  async function readFolders(project) {
    const path = "/api/worktree?projectID=" + Server.EncodeUri(project)
    const reply = await Server.RequestAsync("GET", path, undefined, { server: "local" }).catch(() => undefined)
    /** @type {unknown} */
    const rows = reply?.ok ? reply.json : undefined
    if (Array.isArray(rows)) return rows.map((/** @type {{directory:string}} */ row) => row.directory)
  }
  Server.OnEvent("worktree.updated", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (!payload || typeof payload !== "object" || !("projectID" in payload)) return
    if (typeof payload.projectID === "string") listed.set(payload.projectID, readFolders(payload.projectID))
  })
  /** The main folder of the project, if this folder of it was deleted. @param {Project} project @param {string} path */
  async function replacement({ id, canonical }, path) {
    const folders = await listed.get(id)
    if (!folders || path === canonical || folders.includes(path)) return
    // A folder inside a checkout isn't listed either.
    const reply = await data.rpc("gitState", { directories: [path], fresh: true }).catch(() => undefined)
    return reply && !reply.states.length ? canonical : undefined
  }

  /** Desktop may already have closed the session's tab and shown another. @param {string} id */
  const leftJustNow = (id) => !!left?.from.includes(id) && System.Now() - left.at < CLOSED_TAB_MS

  // Work out where to go while the session is still listed.
  /** @param {string} id @param {string[]} [recent] */
  function next(id, recent = visited) {
    const mode = data.prefs.afterArchive.Get().go
    const found = data.find(id)
    if (mode === "stay" || !found) return
    const { path, key } = found.group
    const rows = data.index.list()
    /** @param {string} [skip] a folder to stay out of */
    function previous(skip) {
      if (mode !== "previous") return
      const candidates = new Set(rows.filter((s) => !skip || s.directory !== skip).map((s) => s.id))
      return recent.find((other) => other !== id && candidates.has(other))
    }
    const items = found.group.items.filter((item) => !item.draft)
    const ordered = data.prefs.options().byStatus ? byStatus(items, data.unread(), data.held()) : items
    const i = ordered.findIndex((item) => item.id === id)
    const target = previous() || (i < 0 ? ordered.at(0)?.id : ordered[i + 1]?.id || ordered[i - 1]?.id)
    const elsewhere = previous(path)
    /** @param {string|undefined} sessionId @param {string} directory */
    function open(sessionId, directory) {
      if (sessionId) Tabs.Open({ server: "local", sessionId })
      else Tabs.Open({ server: "local", directory })
    }
    return () => {
      const project = listed.size ? data.projects().find((entry) => key === entry.id + "\n" + path) : undefined
      if (!project || !listed.has(project.id)) return open(target, path)
      void replacement(project, path).then((main) => {
        if (!shows(id) && !leftJustNow(id)) return
        if (main) open(elsewhere, main)
        else open(target, path)
      })
    }
  }
  /** Where to go once each session archived here is gone. @type {Map<string,()=>void>} */
  const leaving = new Map()
  /** Moves on from a session archived here, at its event or the reply, whichever comes first. By then Desktop may have
   * closed the tab and shown another. It reports that new route only after the event, so a route reported before
   * either one is the person's own choice, which stays. @param {string} id */
  function moveOn(id) {
    const leave = leaving.get(id)
    leaving.delete(id)
    if (!leave || !shown || !shows(id, shown)) return
    remember()
    leave()
  }
  Server.OnEvent("session.archived", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (!payload || typeof payload !== "object" || !("sessionID" in payload)) return
    const id = payload.sessionID
    if (typeof id !== "string") return
    if (data.archiving.delete(id)) return moveOn(id)
    const open = shows(id)
    // Desktop can leave the session before it reports the new route.
    if (!open) remember()
    if (open || leftJustNow(id)) next(id, open ? visited : left?.visited)?.()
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
    const leave = shows(id) ? next(id) : undefined
    const reopen = Tabs.List().some((tab) => tab.server === "local" && tab.sessionId === id)
    data.archiving.add(id)
    if (leave) leaving.set(id, leave)
    try {
      const response = await Server.RequestAsync("PATCH", path, { archived: true }, { server: "local" })
      if (!response.ok) throw new Error("Could not update the session")
    } catch (error) {
      data.archiving.delete(id)
      leaving.delete(id)
      throw error
    }
    moveOn(id)
    Toast.Show({
      title: "Archived " + title,
      actions: [{ label: "Undo", run: () => void undo(path, id, reopen) }],
    })
  }
}
module.exports = { createArchive }
