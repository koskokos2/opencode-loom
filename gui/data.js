const { groupSessions } = require("./model")
const { loomRpc } = require("./rpc")
const { sessionIndex } = require("./sessions")
const { trackAgents } = require("./track-agents")
const { preferences } = require("./preferences")
const { savedValue } = require("./stores")
const { branchPrs } = require("./branch-prs")
const { priorities, statusInput } = require("./git-model")
const { pruneGroups } = require("./generated/folder-groups")
const { changesRoute } = require("./changes-route")
const { installOpenFolder } = require("./open-folder")

/** @param {WindowContext} ctx */
function createData(ctx) {
  const { Server, Store, Tabs, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {StoreValue<Pins>} */
  const pins = savedValue(Store, "pins", { local: [], global: [] })
  /** @type {StoreValue<{unread:string[]}>} */
  const marks = savedValue(Store, "marks", { unread: [] })
  /** @type {StoreValue<{collapsed:string[]}>} */
  const tree = savedValue(Store, "tree", { collapsed: [] })
  /** @type {StoreValue<Snapshot>} */
  const snapshot = savedValue(Store, "snapshot", { sessions: [], projects: [], git: [], prs: [] })
  /** @type {Map<string,GitState>} */
  const git = new Map()
  // Cached startup rows are useful for painting, but cannot establish a new checkpoint.
  const checked = new WeakSet()
  /** @type {Project[]} */
  let projects = []
  /** @type {Snapshot["sessions"]} */
  let cached = []
  let generation = 0
  let lastFetch = 0
  /** @type {Groups | undefined} */
  let model
  let pending = false
  let queued = false
  let allFolders = true
  let discover = false
  let lastDiscovery = -Infinity
  let projectsReady = false
  const dirtyFolders = new Set()
  let allGit = false
  let disposed = false
  const isDisposed = () => disposed
  /** @type {TaskHandle | undefined} */
  let timer
  let error = ""
  const rpc = loomRpc(Server, () => ctx.services.System.Now())
  if (Server.IsLive()) {
    const previous = snapshot.Get()
    for (const entry of previous.git) git.set(entry.directory, entry)
    projects = previous.projects
    cached = previous.sessions
  }

  const index = sessionIndex(ctx, cached, invalidate)
  const agents = trackAgents(ctx, invalidate)
  const prs = branchPrs(rpc, git, Server.IsLive() ? snapshot.Get().prs : [], invalidate, () =>
    ctx.services.System.Now(),
  )
  let forcePrs = false
  const prefs = preferences(ctx, invalidate)
  /** @type {TaskHandle | undefined} */
  let saveTimer
  let saved = JSON.stringify(snapshot.Get())
  function save() {
    saveTimer = undefined
    const sessions = index.snapshot()
    if (disposed || !sessions || error || pending || index.error()) return
    // A startup snapshot, failed fetch or paginated subset cannot establish
    // that a worktree has gone away. Hidden folders are still members.
    const collections = prefs.groups.Get().list
    if (collections.length && projectsReady && !allFolders && index.complete()) {
      const known = new Set(groups().groups.map((g) => g.path))
      const next = pruneGroups(collections, (path) => known.has(path))
      if (next.length !== collections.length || next.some((group, i) => group !== collections[i]))
        prefs.groups.Set({ list: next })
    }
    const next = { sessions, projects, git: Array.from(git.values()), prs: prs.snapshot() }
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
      model = groupSessions(agents.aggregate(index.list()), Tabs.List(), projects, pins.Get())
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
  /** @param {boolean} scan */
  async function loadProjects(scan) {
    const next = []
    const active = (await list("project")).filter((p) => p.id && p.id !== "global" && !p.archived && p.canonical)
    // GET /worktree returns a saved inventory. Only an explicit refresh or
    // opening Sessions should trigger discovery, never worktree.updated itself.
    if (scan) {
      lastDiscovery = ctx.services.System.Now()
      for (const { id } of active) {
        if (disposed) return
        try {
          const result = await Server.RequestAsync(
            "POST",
            "/api/worktree/refresh",
            { projectID: id },
            { server: "local" },
          )
          if (!result.ok) error = "Could not discover all worktrees"
        } catch {
          error = "Could not discover all worktrees"
        }
      }
    }
    for (const project of active) {
      if (disposed) return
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
    projectsReady = true
    invalidate()
  }
  async function refresh(full = true) {
    if (disposed || !Server.IsLive()) return
    if (full) {
      discover = true
      forcePrs = true
      allFolders = true
      index.refresh()
    }
    if (pending) {
      queued = true
      return
    }
    pending = true
    const reloadProjects = allFolders
    const scan = discover
    discover = false
    allFolders = false
    if (reloadProjects) {
      projectsReady = false
      error = ""
    }
    try {
      if (reloadProjects)
        try {
          await loadProjects(scan)
        } catch {
          error = "Could not refresh worktrees"
        }
      if (isDisposed()) return
      const current = Sessions.Routed()
      const every = reloadProjects || allGit
      allGit = false
      const hidden = prefs.options().hidden
      const known = groups()
        .groups.map((g) => g.path)
        .filter((path) => !!path && !hidden.has(path))
      if (current?.serverId === "local" && current.directory) dirtyFolders.add(current.directory)
      const paths = every ? known : known.filter((path) => dirtyFolders.has(path))
      dirtyFolders.clear()
      const activity = priorities(
        index.list(),
        current?.serverId === "local" ? current.directory : "",
        ctx.services.System.Now(),
      )
      const next = await readStatus(rpc, paths, activity, prs.byPath, scan, isDisposed)
      if (isDisposed()) return
      if (every) git.clear()
      else for (const path of paths) git.delete(path)
      for (const [path, state] of next) {
        git.set(path, state)
        checked.add(state)
      }
      prs.refresh(forcePrs)
      forcePrs = false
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
      if (event === "fetched") lastFetch = ctx.services.System.Now()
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
    prs.dispose()
  })
  schedule()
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
    lastFetch: () => lastFetch,
    checked: (/** @type {GitState} */ state) => checked.has(state),
    prs: prs.byPath,
    refreshBranches: () => prs.refresh(true),
    onBranchPrs: prs.onBranchPrs,
    rpc,
    refresh,
    /** @param {string[]} [paths] */
    pollGit: (paths) => {
      if (pending || disposed) return
      if (paths) for (const path of paths) dirtyFolders.add(path)
      else allGit = true
      schedule()
    },
    refreshFolder: (/** @type {string} */ directory) => {
      dirtyFolders.add(directory)
      forcePrs = true
      schedule()
    },
    discover: () => {
      if (!Server.IsLive() || discover || ctx.services.System.Now() - lastDiscovery < 30000) return
      discover = true
      reload()
    },
    invalidate,
    index,
    changes: changesRoute(ctx, index.unused),
    openIn: installOpenFolder(ctx, isDisposed),
    agents,
    unread: () => new Set([...index.unread(), ...marks.Get().unread]),
    prefs,
    generation: () => generation,
    error: () => error || index.error(),
  }
}

/** @param {Rpc} rpc @param {string[]} paths @param {ReturnType<typeof priorities>} activity
 * @param {Map<string,BranchPr>} prs @param {boolean} scan @param {()=>boolean} disposed */
async function readStatus(rpc, paths, activity, prs, scan, disposed) {
  paths.sort((a, b) => (activity.get(b) || 0) - (activity.get(a) || 0))
  /** @type {Map<string,GitState>} */
  const next = new Map()
  for (let i = 0; i < paths.length && !disposed(); i += 100) {
    const states = await rpc("gitState", statusInput(paths.slice(i, i + 100), activity, prs, scan))
    for (const state of states.states) next.set(state.directory, state)
  }
  return next
}

module.exports = { createData }
