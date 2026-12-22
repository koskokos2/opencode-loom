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
/** Every open project with its worktrees, or nothing once the window closes.
 * @param {ServerService} server @param {boolean} scan @param {()=>boolean} disposed
 * @returns {Promise<{projects:Project[],partial:boolean}|undefined>} */
async function readProjects(server, scan, disposed) {
  /** @type {Project[]} */
  const projects = []
  let partial = false
  const active = (await list(server, "project")).filter((p) => p.id && p.id !== "global" && !p.archived && p.canonical)
  // GET /worktree returns a saved inventory. Only an explicit refresh or
  // opening Sessions should trigger discovery, never worktree.updated itself.
  if (scan)
    for (const { id } of active) {
      if (disposed()) return
      try {
        const result = await server.RequestAsync(
          "POST",
          "/api/worktree/refresh",
          { projectID: id },
          { server: "local" },
        )
        if (!result.ok) partial = true
      } catch {
        partial = true
      }
    }
  for (const project of active) {
    if (disposed()) return
    const trees = await list(server, "worktree?projectID=" + server.EncodeUri(project.id))
    const directories = Array.from(new Set([project.canonical, ...trees.map((t) => t.directory).filter(Boolean)]))
    projects.push({
      id: project.id,
      name: project.name || "",
      canonical: project.canonical,
      directories,
      active: project.active,
    })
  }
  return { projects, partial }
}
module.exports = { readProjects }
