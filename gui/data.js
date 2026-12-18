const { groupSessions } = require("./model")
const { loomRpc } = require("./rpc")
const { sessionIndex } = require("./sessions")
const { preferences } = require("./preferences")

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
  const dirtyFolders = new Set()
  let allGit = false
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

  const index = sessionIndex(ctx, cached, invalidate)
  const prefs = preferences(ctx, invalidate)
  /** @type {TaskHandle | undefined} */
  let saveTimer
  let saved = JSON.stringify(snapshot.Get())
  function save() {
    saveTimer = undefined
    const sessions = index.snapshot()
    if (disposed || !sessions || error || pending || index.error()) return
    const next = { ...snapshot.Get(), sessions, projects, git: Array.from(git.values()) }
    const key = JSON.stringify(next)
    if (key === saved) return
    saved = key
    snapshot.Set(next)
  }
  function invalidate() {
    if (disposed) return
    model = undefined
    generation++
    changed.Fire()
    if (Server.IsLive() && !saveTimer) saveTimer = task.delay(1, save)
  }
  function groups() {
    changed.Version()
    if (!model) {
      model = groupSessions(index.list(), Tabs.List(), projects, pins.Get())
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
    if (full) {
      allFolders = true
      index.refresh()
    }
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
      const current = Sessions.Routed()
      const every = reloadProjects || allGit
      allGit = false
      const known = groups()
        .groups.map((g) => g.path)
        .filter(Boolean)
      if (current?.serverId === "local" && current.directory) dirtyFolders.add(current.directory)
      const paths = every ? known : known.filter((path) => dirtyFolders.has(path))
      dirtyFolders.clear()
      /** @type {Map<string,GitState>} */
      const next = new Map()
      for (let i = 0; i < paths.length; i += 100) {
        const states = await rpc("gitState", { directories: paths.slice(i, i + 100), fresh: true })
        if (isDisposed()) return
        for (const state of states.states) next.set(state.directory, state)
      }
      if (every) git.clear()
      else for (const path of paths) git.delete(path)
      for (const [path, state] of next) git.set(path, state)
      if (error === "Could not refresh Git status" && paths.length) error = ""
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
  Sessions.RoutedChanged.Connect((session) => {
    if (session?.serverId === "local" && marks.Get().unread.includes(session.id))
      marks.Set({ unread: marks.Get().unread.filter((id) => id !== session.id) })
    invalidate()
    schedule()
  })
  Tabs.Changed.Connect(invalidate)
  ctx.FocusChanged.Connect((focused) => {
    if (focused) reload()
  })
  for (const event of ["session.idle", "file.edited", "vcs.branch.updated"]) {
    Server.OnEvent(event, { server: "local" }).Connect((e) => {
      if (e.directory) dirtyFolders.add(e.directory)
      schedule()
    })
  }
  // A Git notification can concern an inactive checkout. Coalesce affected
  // directories without listing projects and worktrees on every stage or fetch.
  for (const event of ["changed", "fetched"]) {
    Server.OnEvent("rpc.opencode-worktree-sidebar." + event, { server: "local" }).Connect((e) => {
      /** @type {unknown} */
      const payload = e.data
      if (payload && typeof payload === "object" && "directory" in payload && typeof payload.directory === "string")
        dirtyFolders.add(payload.directory)
      else if (
        payload &&
        typeof payload === "object" &&
        "directories" in payload &&
        Array.isArray(payload.directories)
      ) {
        for (const path of payload.directories) if (typeof path === "string") dirtyFolders.add(path)
      } else allGit = true
      schedule()
    })
  }
  pins.Changed.Connect(invalidate)
  tree.Changed.Connect(invalidate)
  marks.Changed.Connect(invalidate)
  for (const prefix of ["worktree.updated", "project.updated", "session.created", "session.moved"]) {
    Server.OnEvent(prefix, { server: "local" }).Connect(reload)
  }
  Server.Connected.Connect(reload)
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
    saveTimer?.cancel()
  })
  schedule()
  const unread = () => new Set([...index.unread(), ...marks.Get().unread])
  return {
    projects: () => {
      changed.Version()
      return projects
    },
    groups,
    tree,
    pins,
    marks,
    git,
    rpc,
    refresh,
    invalidate,
    index,
    unread,
    prefs,
    generation: () => generation,
    error: () => error || index.error(),
  }
}

module.exports = { createData }
