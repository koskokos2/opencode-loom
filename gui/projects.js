/** @param {ServerService} server @param {string} path */
async function list(server, path) {
  const result = await server.RequestAsync("GET", "/api/" + path, undefined, { server: "local" })
  /** @type {unknown} */
  const json = result.json
  if (!result.ok || !Array.isArray(json)) throw new Error("Failed to load folders")
  return json.map((value) => {
    /** @type {unknown} */
    const row = value
    if (!row || typeof row !== "object") throw new Error("Invalid folder")
    const time = "time" in row && row.time && typeof row.time === "object" ? row.time : undefined
    return {
      id: "id" in row && typeof row.id === "string" ? row.id : "",
      canonical: "canonical" in row && typeof row.canonical === "string" ? row.canonical : "",
      directory: "directory" in row && typeof row.directory === "string" ? row.directory : "",
      name: "name" in row && typeof row.name === "string" ? row.name : "",
      archived: time && "archived" in time && time.archived,
      active: time && "active" in time && typeof time.active === "number" ? time.active : 0,
    }
  })
}
/** Every open project with its worktrees as the server last saved them, or nothing once the window closes.
 * A project whose worktrees can't be read keeps its `previous` folders.
 * @param {ServerService} server @param {Project[]} previous @param {()=>boolean} disposed
 * @returns {Promise<{projects:Project[],partial:boolean}|undefined>} */
async function readProjects(server, previous, disposed) {
  /** @type {Project[]} */
  const projects = []
  let partial = false
  const active = (await list(server, "project")).filter((p) => p.id && p.id !== "global" && !p.archived && p.canonical)
  for (const project of active) {
    if (disposed()) return
    /** @type {string[]} */
    let folders
    try {
      const trees = await list(server, "worktree?projectID=" + server.EncodeUri(project.id))
      folders = trees.map((t) => t.directory).filter(Boolean)
    } catch {
      partial = true
      folders = previous.find((p) => p.id === project.id)?.directories || []
    }
    projects.push({
      id: project.id,
      name: project.name || "",
      canonical: project.canonical,
      directories: Array.from(new Set([project.canonical, ...folders])),
      active: project.active,
    })
  }
  return { projects, partial }
}

/** Asks the server to look for worktrees made outside OpenCode, one project at a time.
 * @param {ServerService} server @param {Project[]} projects @param {()=>boolean} disposed
 * @returns {Promise<boolean>} whether every project could be searched */
async function findWorktrees(server, projects, disposed) {
  let found = true
  for (const { id } of projects) {
    if (disposed()) break
    try {
      const result = await server.RequestAsync("POST", "/api/worktree/refresh", { projectID: id }, { server: "local" })
      if (!result.ok) found = false
    } catch {
      found = false
    }
  }
  return found
}

/** Open projects and their folders. A failed read keeps what was known and is tried again.
 * @param {WindowContext} ctx @param {Project[]} saved @param {{invalidate:()=>void,reload:()=>void}} deps */
function projectIndex(ctx, saved, { invalidate, reload }) {
  const { Server, System } = ctx.services
  let projects = saved
  let wanted = false
  let searching = false
  let searched = -Infinity
  let complete = false
  let loaded = false
  let failures = 0
  let error = ""
  let searchError = ""
  let disposed = false
  /** @type {TaskHandle | undefined} */
  let retry
  const isDisposed = () => disposed
  async function load() {
    complete = false
    try {
      const next = await readProjects(Server, projects, isDisposed)
      if (!next) return
      projects = next.projects
      complete = !next.partial
      loaded = true
    } catch {
      if (isDisposed()) return
    }
    error = complete ? "" : "Could not refresh worktrees"
    failures = complete ? 0 : failures + 1
    retry?.cancel()
    retry = undefined
    if (failures)
      retry = task.delay(Math.min(300, 2 ** failures), () => {
        // The next load cancels `retry`, which must not be the task that started it.
        retry = undefined
        reload()
      })
    invalidate()
  }
  // Searching every project can take a while, so nothing else waits for it.
  async function search() {
    if (!wanted || searching) return
    wanted = false
    searching = true
    searched = System.Now()
    const found = await findWorktrees(Server, projects, isDisposed)
    searching = false
    searchError = found ? "" : "Could not discover all worktrees"
    reload()
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    retry?.cancel()
  })
  return {
    list: () => projects,
    load,
    search,
    /** Search for worktrees once the next load ends. */
    want: () => {
      wanted = true
    },
    recent: () => wanted || searching || System.Now() - searched < 30000,
    clearSearchError: () => {
      searchError = ""
    },
    error: () => error,
    searchError: () => searchError,
    /** Every project's folders were read, so a folder missing from them is gone. */
    complete: () => complete,
    loaded: () => loaded,
  }
}

/** Whether a session was created in, or moved to, a folder or project that isn't listed yet.
 * Subagents work in their parent's project.
 * @param {ServerEvent} event @param {Folder[]} folders @param {Project[]} projects */
function newFolder(event, folders, projects) {
  /** @type {unknown} */
  const payload = event.data
  if (!payload || typeof payload !== "object") return true
  if ("parentID" in payload && payload.parentID) return false
  const location = "location" in payload && payload.location
  const directory = location && typeof location === "object" && "directory" in location && location.directory
  const project = "projectID" in payload && payload.projectID
  return (
    !folders.some((folder) => folder.path === directory) ||
    !(!project || project === "global" || projects.some((entry) => entry.id === project))
  )
}
module.exports = { projectIndex, newFolder }
