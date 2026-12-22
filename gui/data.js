const { groupSessions } = require("./model")
const { status, statusRank } = require("./session-order")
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
const { gitEvents } = require("./git-events")
const { readProjects } = require("./projects")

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
  let projectsLoaded = false
  /** @type {{id:string,rank:number}|undefined} */
  let held
  const dirtyFolders = new Set()
  /** @type {Set<string>} */
  const archiving = new Set()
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
      const { only } = prefs.sidebar()
      if (only && !countStatus(model)[only]) prefs.clearOnly()
    }
    return model
  }
  /** @returns {Set<string>} */
  const unread = () => new Set([...index.unread(), ...marks.Get().unread])
  /** @param {Groups} shown */
  function countStatus(shown) {
    const ids = unread()
    const { hidden } = prefs.options()
    /** @type {Record<string,number>} */
    const counts = {}
    const entries = [...shown.pinned, ...shown.groups.flatMap((group) => group.items.map((item) => ({ group, item })))]
    for (const { group, item } of entries) {
      const kind = status(item, ids)
      if (kind && !hidden.has(group.path)) counts[kind] = (counts[kind] || 0) + 1
    }
    return counts
  }
  /** @param {string} id @returns {{group:Folder,item:Item}|undefined} */
  function find(id) {
    const { groups: folders, pinned } = groups()
    const pin = pinned.find((entry) => entry.item.id === id)
    if (pin) return pin
    for (const group of folders) {
      const item = group.items.find((entry) => entry.id === id)
      if (item) return { group, item }
    }
  }
  /** @param {boolean} scan */
  async function loadProjects(scan) {
    if (scan) lastDiscovery = ctx.services.System.Now()
    const next = await readProjects(Server, scan, isDisposed)
    if (!next) return
    if (next.partial) error = "Could not discover all worktrees"
    projects = next.projects
    projectsReady = true
    projectsLoaded = true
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
      for (const [path, state] of next) git.set(path, state)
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
    if (session?.serverId !== "local") held = undefined
    else if (held?.id !== session.id) {
      const item = find(session.id)?.item
      const seen = !index.unviewed(session.id) && !marks.Get().unread.includes(session.id)
      held = item && { id: item.id, rank: statusRank(item, new Set(seen ? [] : [item.id])) }
    }
    if (session?.serverId === "local" && marks.Get().unread.includes(session.id))
      marks.Set({ unread: marks.Get().unread.filter((id) => id !== session.id) })
    invalidate()
    schedule()
  })
  Tabs.Changed.Connect(invalidate)
  ctx.FocusChanged.Connect((focused) => {
    if (focused) reload()
  })
  gitEvents(ctx, {
    schedule,
    touch: (directory) => dirtyFolders.add(directory),
    touchAll: () => {
      allGit = true
    },
    fetched: () => {
      lastFetch = ctx.services.System.Now()
    },
  })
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
    prs: prs.byPath,
    refreshBranches: () => prs.refresh(true),
    onBranchPrs: prs.onBranchPrs,
    applyPr: prs.apply,
    rpc,
    refresh,
    /** @param {string[]} [paths] */
    pollGit: (paths) => {
      if (pending || disposed) return
      if (paths) for (const path of paths) dirtyFolders.add(path)
      else allGit = true
      schedule()
    },
    refreshFolder: (/** @type {string} */ directory, siblings = false) => {
      dirtyFolders.add(directory)
      // Worktrees share remote refs, so a pull or push can move all of their counts.
      const project = siblings && projects.find((entry) => entry.directories.includes(directory))
      if (project) for (const path of project.directories) dirtyFolders.add(path)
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
    unread,
    held: () => held,
    find,
    activity: () => countStatus(groups()),
    /** Whether the session list has yet to arrive, or couldn't be read. */
    loading: () => {
      if (!Server.IsLive() || (index.ready() && projectsLoaded)) return
      return index.error() || error ? "failed" : "loading"
    },
    reducedMotion: () => ctx.services.App.ReducedMotion(),
    /** Sessions Loom is archiving itself, so their events don't also count as archived elsewhere. */
    archiving,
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
