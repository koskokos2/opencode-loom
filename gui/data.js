const { groupSessions } = require("./model")
const { loomRpc } = require("./rpc")

/** @param {WindowContext} ctx */
function createData(ctx) {
  const { Server, Store, Tabs, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {StoreValue<Pins>} */
  const pins = Store.Value("pins", { local: [], global: [] })
  /** @type {StoreValue<{unread:string[]}>} */
  const marks = Store.Value("marks", { unread: [] })
  /** @type {StoreValue<{collapsed:string[]}>} */
  const tree = Store.Value("tree", { collapsed: [] })
  /** @type {StoreValue<Snapshot>} */
  const snapshot = Store.Value("snapshot", { sessions: [], projects: [], git: [], prs: [] })
  /** @type {Map<string,GitState>} */
  const git = new Map()
  /** @type {Project[]} */
  let projects = []
  /** @type {Snapshot["sessions"]} */
  let cached = []
  let generation = 0
  /** @type {Groups | undefined} */
  let model
  let pending = false
  let queued = false
  let allFolders = true
  let disposed = false
  const isDisposed = () => disposed
  /** @type {TaskHandle | undefined} */
  let timer
  let error = ""
  const rpc = loomRpc(Server)
  if (Server.IsLive()) {
    const previous = snapshot.Get()
    if (Array.isArray(previous.git)) for (const entry of previous.git) git.set(entry.directory, entry)
    if (Array.isArray(previous.projects)) projects = previous.projects
    if (Array.isArray(previous.sessions)) cached = previous.sessions
  }

  function invalidate() {
    if (disposed) return
    model = undefined
    generation++
    changed.Fire()
  }
  function groups() {
    changed.Version()
    if (!model) {
      const live = Sessions.List({ server: "local" })
      const sessions = live.length ? live : cached.map((s) => ({ ...s, serverId: "local" }))
      const paths = projects.flatMap((project) => project.directories)
      model = groupSessions(sessions, Tabs.List(), paths, pins.Get())
    }
    return model
  }
  /** @param {string} path */
  async function list(path) {
    const result = await Server.RequestAsync("GET", "/api/" + path, undefined, { server: "local" })
    /** @type {unknown} */
    const json = result.json
    if (!result.ok || !Array.isArray(json)) throw new Error("Failed to load folders")
    return json.map((value) => {
      /** @type {unknown} */
      const row = value
      if (!row || typeof row !== "object") throw new Error("Invalid folder")
      return {
        id: "id" in row && typeof row.id === "string" ? row.id : "",
        canonical: "canonical" in row && typeof row.canonical === "string" ? row.canonical : "",
        directory: "directory" in row && typeof row.directory === "string" ? row.directory : "",
        name: "name" in row && typeof row.name === "string" ? row.name : "",
        archived:
          "time" in row && row.time && typeof row.time === "object" && "archived" in row.time && row.time.archived,
        active:
          "time" in row &&
          row.time &&
          typeof row.time === "object" &&
          "active" in row.time &&
          typeof row.time.active === "number"
            ? row.time.active
            : 0,
      }
    })
  }
  async function loadProjects() {
    const next = []
    for (const project of await list("project")) {
      if (disposed) return
      if (!project.id || project.id === "global" || project.archived || !project.canonical) continue
      const trees = await list("worktree?projectID=" + Server.EncodeUri(project.id))
      const directories = Array.from(new Set([project.canonical, ...trees.map((t) => t.directory).filter(Boolean)]))
      next.push({
        id: project.id,
        name: project.name || "",
        canonical: project.canonical,
        directories,
        active: project.active,
      })
    }
    projects = next
    invalidate()
  }
  async function refresh(full = true) {
    if (disposed || !Server.IsLive()) return
    if (full) allFolders = true
    if (pending) {
      queued = true
      return
    }
    pending = true
    const reloadProjects = allFolders
    allFolders = false
    if (reloadProjects) error = ""
    try {
      if (reloadProjects)
        try {
          await loadProjects()
        } catch {
          error = "Could not refresh worktrees"
        }
      if (isDisposed()) return
      cached = []
      invalidate()
      const current = Sessions.Routed()
      const paths = reloadProjects
        ? groups()
            .groups.map((g) => g.path)
            .filter(Boolean)
        : current?.serverId === "local" && current.directory
          ? [current.directory]
          : []
      /** @type {Map<string,GitState>} */
      const next = new Map()
      for (let i = 0; i < paths.length; i += 100) {
        const states = await rpc.gitState({ directories: paths.slice(i, i + 100), fresh: true })
        if (isDisposed()) return
        for (const state of states.states) next.set(state.directory, state)
      }
      if (reloadProjects) git.clear()
      else for (const path of paths) git.delete(path)
      for (const [path, state] of next) git.set(path, state)
      if (error === "Could not refresh Git status" && paths.length) error = ""
      if (reloadProjects && !error) {
        const sessions = Sessions.List({ server: "local" })
          .filter((s) => !s.parentId)
          .slice(0, 200)
          .map((s) => ({
            id: s.id,
            title: s.title || "",
            projectID: s.projectId || "",
            directory: s.directory || "",
            updated: s.updated || 0,
            empty: !s.title,
          }))
        snapshot.Set({ ...snapshot.Get(), sessions, projects, git: Array.from(git.values()) })
      }
    } catch {
      error = "Could not refresh Git status"
    } finally {
      pending = false
      invalidate()
      if (queued && !isDisposed()) {
        queued = false
        schedule()
      }
    }
  }
  function schedule() {
    if (timer || disposed) return
    timer = task.delay(0.3, () => {
      timer = undefined
      void refresh(false)
    })
  }
  function reload() {
    allFolders = true
    invalidate()
    schedule()
  }
  Sessions.Changed.Connect(invalidate)
  Sessions.RoutedChanged.Connect(() => {
    invalidate()
    schedule()
  })
  Tabs.Changed.Connect(invalidate)
  ctx.FocusChanged.Connect((focused) => {
    if (focused) reload()
  })
  for (const event of ["session.idle", "file.edited", "vcs.branch.updated"]) {
    Server.OnEvent(event, { server: "local" }).Connect(schedule)
  }
  pins.Changed.Connect(invalidate)
  tree.Changed.Connect(invalidate)
  marks.Changed.Connect(invalidate)
  for (const prefix of [
    "worktree.updated",
    "project.updated",
    "session.created",
    "session.archived",
    "session.deleted",
    "session.moved",
    "rpc.opencode-worktree-sidebar.changed",
    "rpc.opencode-worktree-sidebar.fetched",
  ]) {
    Server.OnEvent(prefix, { server: "local" }).Connect(reload)
  }
  Server.Connected.Connect(reload)
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
  })
  schedule()
  return { groups, tree, pins, marks, git, refresh, invalidate, generation: () => generation, error: () => error }
}

module.exports = { createData }
