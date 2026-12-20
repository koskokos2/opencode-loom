const { decodeSession } = require("./sessions")
const { busyInside, sameCheckout } = require("./git-model")

/** @param {ServerService} server @param {string} projectID @param {string} from */
async function createWorktree(server, projectID, from) {
  const result = await server.RequestAsync(
    "POST",
    "/api/worktree",
    { projectID, from, branch: "HEAD" },
    { server: "local" },
  )
  /** @type {unknown} */
  const json = result.json
  if (
    !result.ok ||
    !json ||
    typeof json !== "object" ||
    !("directory" in json) ||
    typeof json.directory !== "string" ||
    !json.directory
  )
    throw new Error("Could not create a worktree")
  return json.directory
}
/** @param {string} parent @param {string} path */
function inside(parent, path) {
  const base = parent.replace(/\\/g, "/").replace(/\/+$/, "")
  const folder = path.replace(/\\/g, "/").replace(/\/+$/, "")
  return !!base && (base === folder || folder.startsWith(base + "/"))
}
/** @param {ServerService} server @param {string} projectID @param {string} directory */
async function sessionsIn(server, projectID, directory) {
  const ids = []
  let cursor = ""
  const seen = new Set()
  do {
    const suffix = cursor
      ? "cursor=" + server.EncodeUri(cursor)
      : "project=" + server.EncodeUri(projectID) + "&parentID=null&archived=false"
    const result = await server.RequestAsync("GET", "/api/session?limit=100&" + suffix, undefined, { server: "local" })
    /** @type {unknown} */
    const page = result.json
    if (!result.ok || !page || typeof page !== "object" || !("data" in page) || !Array.isArray(page.data))
      throw new Error("Could not check the worktree’s sessions.")
    for (const raw of page.data) {
      const row = decodeSession(raw)
      if (row?.projectID === projectID && inside(directory, row.directory)) {
        if ((row.busy || 0) > (row.idle || 0))
          throw new Error("Wait for active sessions to finish before removing this worktree.")
        ids.push(row.id)
      }
    }
    const info = "cursor" in page ? page.cursor : undefined
    cursor = info && typeof info === "object" && "next" in info && typeof info.next === "string" ? info.next : ""
    if (seen.has(cursor)) throw new Error("Could not finish checking sessions.")
    seen.add(cursor)
  } while (cursor)
  return [...new Set(ids)].sort()
}
/** @param {unknown} json */
function needsForce(json) {
  if (!json || typeof json !== "object") return false
  const detail = "data" in json ? json.data : json
  return !!detail && typeof detail === "object" && "forceRequired" in detail && detail.forceRequired === true
}
/** @param {WindowContext} ctx @param {TreeData} data @param {(directory:string)=>boolean} locked */
function worktrees(ctx, data, locked) {
  const { Server, Dialog, Toast, Tabs, Sessions } = ctx.services
  const pending = new Set()
  let disposed = false
  const isDisposed = () => disposed
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  /** @param {string} directory */
  const projectFor = (directory) => data.projects().find((p) => p.directories.includes(directory))
  /** @param {string} directory @returns {MenuEntry[]} */
  function items(directory) {
    const project = projectFor(directory)
    if (!project || !Server.IsLive()) return []
    return [
      { id: "worktree-create", title: "New worktree", icon: "plus" },
      ...(directory !== project.canonical
        ? [{ id: "worktree-remove", title: "Delete worktree", icon: "outline-trash", danger: true }]
        : []),
    ]
  }
  /** @param {Project} project @param {string} directory */
  async function remove(project, directory) {
    const { canonical, id: projectID } = project
    if (!canonical || canonical === directory) return
    async function inspect() {
      if (
        locked(directory) ||
        projectFor(directory)?.canonical !== canonical ||
        data.projects().some((p) => p.directories.some((d) => d !== directory && inside(directory, d)))
      )
        throw new Error("Check for another worktree or Git action in this folder before continuing.")
      const [result, ids] = await Promise.all([
        data.rpc("gitState", { directories: [directory, canonical], fresh: true }),
        sessionsIn(Server, projectID, directory),
      ])
      const state = result.states.find((s) => s.directory === directory)
      if (!state || !result.states.some((s) => s.directory === canonical))
        throw new Error("Could not verify both checkouts. Refresh Git status and try again.")
      if (busyInside(directory, data.projects(), data.index.list(), new Set(data.agents.running.keys())))
        throw new Error("Wait for active sessions to finish before removing this worktree.")
      return { state, ids }
    }
    const { state, ids } = await inspect()
    const details = [
      directory,
      state.branch ? `The branch ${state.branch} will be kept.` : "Detached HEAD: commits may become unreachable.",
      ids.length === 1 ? "1 session will be archived." : ids.length ? `${ids.length} sessions will be archived.` : "",
      state.changes === 1
        ? "1 file has local changes."
        : state.changes
          ? `${state.changes} files have local changes.`
          : "",
    ]
      .filter(Boolean)
      .join("\n")
    /** @param {boolean} force */
    async function attempt(force) {
      if (isDisposed() || Dialog.AnyOpen()) return
      const ok = await Dialog.ConfirmAsync({
        title: force ? "Discard local changes and delete this worktree?" : "Delete linked worktree?",
        body: force ? details + "\nUncommitted and untracked files will be permanently deleted." : details,
        confirmLabel: force ? "Discard and delete" : "Delete worktree",
        destructive: true,
      })
      if (!ok) return
      const fresh = await inspect()
      if (disposed) return
      if (
        !sameCheckout(state, fresh.state) ||
        state.changes !== fresh.state.changes ||
        JSON.stringify(ids) !== JSON.stringify(fresh.ids)
      )
        throw new Error("The worktree changed. Check it before deleting.")
      return Server.RequestAsync("DELETE", "/api/worktree", { directory, projectID, force }, { server: "local" })
    }
    let result = await attempt(false)
    if (result && !result.ok && needsForce(result.json)) result = await attempt(true)
    if (!result) return
    if (!result.ok) throw new Error("OpenCode could not remove the worktree.")
    let skipped = 0
    for (const id of ids) {
      try {
        const path = "/api/session/" + Server.EncodeUri(id)
        const check = await Server.RequestAsync("GET", path, undefined, { server: "local" })
        /** @type {unknown} */
        const body = check.json
        const row =
          check.ok && body && typeof body === "object" && "data" in body ? decodeSession(body.data) : undefined
        if (!check.ok) {
          skipped++
          continue
        }
        if (!row || row.projectID !== projectID || !inside(directory, row.directory)) continue
        if ((row.busy || 0) > (row.idle || 0)) {
          skipped++
          continue
        }
        const archived = await Server.RequestAsync("PATCH", path, { archived: true }, { server: "local" })
        if (!archived.ok) skipped++
      } catch {
        skipped++
      }
    }
    if (disposed) return
    const current = Sessions.Routed()
    if (current?.serverId === "local" && inside(directory, current.directory))
      Tabs.Open({ server: "local", directory: canonical })
    if (skipped) Toast.Error(`Worktree removed. Could not archive ${skipped} sessions.`)
    else Toast.Show({ title: "Worktree deleted", description: directory })
  }
  /** @param {string} id @param {string} directory */
  async function run(id, directory) {
    const project = projectFor(directory)
    if (!project || isDisposed() || pending.has(directory) || locked(directory)) return
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    pending.add(directory)
    try {
      if (id === "worktree-remove") await remove(project, directory)
      else if (
        id === "worktree-create" &&
        (await Dialog.ConfirmAsync({
          title: "Create a new worktree?",
          body: `Start at the current commit in ${directory} with a detached HEAD. Uncommitted changes stay here. Create a branch before committing.`,
          confirmLabel: "Create worktree",
        }))
      ) {
        const path = await createWorktree(Server, project.id, directory)
        if (!disposed) Tabs.Open({ server: "local", directory: path })
      }
    } catch (e) {
      if (!disposed) Toast.Error(e instanceof Error ? e.message : "Worktree action failed.")
    } finally {
      pending.delete(directory)
      if (!disposed) void data.refresh()
    }
  }
  return { items, run, busy: (/** @type {string} */ path) => pending.has(path) }
}
module.exports = { createWorktree, worktrees, sessionsIn }
