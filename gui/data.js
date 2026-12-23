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
const { projectIndex, newFolder } = require("./projects")
const { onLocalConnection } = require("./server-events")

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
  let generation = 0
  let lastFetch = 0
  /** @type {Groups | undefined} */
  let model
  let pending = false
  let queued = false
  let allFolders = true
  /** @type {{id:string,rank:number}|undefined} */
  let held
  const dirtyFolders = new Set()
  /** @type {Set<string>} */
  const archiving = new Set()
  /** Folders whose Git status has been asked for. Others are checked as they appear. @type {Set<string>} */
  const checked = new Set()
  /** Folders shown again after being hidden, until their Git status is known. @type {Set<string>} */
  const restored = new Set()
  let allGit = true
  let urgentGit = false
  let disposed = false
  const isDisposed = () => disposed
  /** @type {TaskHandle | undefined} */
  let timer
  let gitError = ""
  const error = () => projects.error() || gitError || projects.searchError()
  const rpc = loomRpc(Server, () => ctx.services.System.Now())
  const previous = Server.IsLive() ? snapshot.Get() : { sessions: [], projects: [], git: [], prs: [] }
  for (const entry of previous.git) git.set(entry.directory, entry)
  const projects = projectIndex(ctx, previous.projects, { invalidate, reload: reloadProjects })
  const index = sessionIndex(ctx, previous.sessions, invalidate)
  const agents = trackAgents(ctx, invalidate)
  const prs = branchPrs(rpc, git, previous.prs, invalidate, () => ctx.services.System.Now())
  let forcePrs = false
  const prefs = preferences(ctx, invalidate, (paths) => {
    for (const path of paths) if (!checked.has(path)) restored.add(path)
  })
  /** @type {TaskHandle | undefined} */
  let saveTimer
  let saved = JSON.stringify(snapshot.Get())
  // Another window can group a folder only it lists, such as one with nothing but a draft.
  const everListed = new Set([
    ...previous.projects.flatMap((p) => p.directories),
    ...previous.sessions.map((s) => s.directory),
  ])
  function save() {
    saveTimer = undefined
    const sessions = index.snapshot()
    if (disposed || !sessions || error() || pending || index.error()) return
    // A startup snapshot, failed fetch or paginated subset cannot establish
    // that a worktree has gone away. Hidden folders are still members.
    const collections = prefs.groups.Get().list
    if (collections.length && projects.complete() && !allFolders && index.complete()) {
      const known = new Set(groups().groups.map((g) => g.path))
      const next = pruneGroups(collections, (path) => known.has(path) || !everListed.has(path))
      if (next.length !== collections.length || next.some((group, i) => group !== collections[i]))
        prefs.groups.Set({ list: next })
    }
    for (const group of groups().groups) everListed.add(group.path)
    const next = { sessions, projects: projects.list(), git: Array.from(git.values()), prs: prs.snapshot() }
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
      model = groupSessions(agents.aggregate(index.list()), Tabs.List(), projects.list(), pins.Get())
      const { only } = prefs.sidebar()
      if (only && !countStatus(model)[only]) prefs.clearOnly()
      if (!pending && visibleFolders(model).some((path) => !checked.has(path))) schedule()
    }
    return model
  }
  /** @param {Groups} shown */
  function visibleFolders(shown) {
    const { hidden } = prefs.options()
    return shown.groups.map((g) => g.path).filter((path) => !!path && !hidden.has(path))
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
  async function refresh(full = true) {
    if (disposed || !Server.IsLive()) return
    if (full) {
      projects.want()
      urgentGit = true
      allGit = true
      forcePrs = true
      allFolders = true
      index.refresh()
    }
    if (pending) {
      queued = true
      return
    }
    pending = true
    const listing = allFolders
    allFolders = false
    try {
      if (listing) await projects.load()
      if (isDisposed()) return
      void projects.search()
      const current = Sessions.Routed()
      const every = allGit
      const urgent = urgentGit
      allGit = false
      urgentGit = false
      const known = visibleFolders(groups())
      if (current?.serverId === "local" && current.directory) dirtyFolders.add(current.directory)
      const paths = every ? known : known.filter((path) => dirtyFolders.has(path) || !checked.has(path))
      dirtyFolders.clear()
      const listed = new Set(known)
      for (const path of checked)
        if (!listed.has(path)) {
          checked.delete(path)
          git.delete(path)
        }
      for (const path of paths) checked.add(path)
      const activity = priorities(
        index.list(),
        current?.serverId === "local" ? current.directory : "",
        ctx.services.System.Now(),
      )
      const next = await readStatus(rpc, paths, activity, prs.byPath, urgent, isDisposed)
      if (isDisposed()) return
      if (every) git.clear()
      else for (const path of paths) git.delete(path)
      for (const [path, state] of next) git.set(path, state)
      for (const path of paths) restored.delete(path)
      prs.refresh(forcePrs)
      forcePrs = false
      if (paths.length) gitError = ""
    } catch {
      gitError = "Could not refresh Git status"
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
  function reloadProjects() {
    allFolders = true
    schedule()
  }
  function reload() {
    projects.clearSearchError()
    allGit = true
    invalidate()
    reloadProjects()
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
  for (const prefix of ["worktree.updated", "project.updated"])
    Server.OnEvent(prefix, { server: "local" }).Connect(reload)
  for (const prefix of ["session.created", "session.moved"])
    Server.OnEvent(prefix, { server: "local" }).Connect((event) => {
      if (newFolder(event, groups().groups, projects.list())) reloadProjects()
    })
  onLocalConnection(ctx, (connected) => {
    if (connected) index.refresh()
    reload()
  })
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
      return projects.list()
    },
    groups,
    tree,
    pins,
    marks,
    git,
    restored,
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
      const project = siblings && projects.list().find((entry) => entry.directories.includes(directory))
      if (project) for (const path of project.directories) dirtyFolders.add(path)
      forcePrs = true
      schedule()
    },
    discover: () => {
      if (!Server.IsLive() || projects.recent()) return
      projects.want()
      urgentGit = true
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
      if (!Server.IsLive() || (index.ready() && projects.loaded())) return
      return index.error() || error() ? "failed" : "loading"
    },
    reducedMotion: () => ctx.services.App.ReducedMotion(),
    /** Sessions Loom is archiving itself, so their events don't also count as archived elsewhere. */
    archiving,
    prefs,
    generation: () => generation,
    error: () => error() || index.error(),
  }
}

/** @param {Rpc} rpc @param {string[]} paths @param {ReturnType<typeof priorities>} activity
 * @param {Map<string,BranchPr>} prs @param {boolean} urgent @param {()=>boolean} disposed */
async function readStatus(rpc, paths, activity, prs, urgent, disposed) {
  paths.sort((a, b) => (activity.get(b) || 0) - (activity.get(a) || 0))
  /** @type {Map<string,GitState>} */
  const next = new Map()
  for (let i = 0; i < paths.length && !disposed(); i += 100) {
    const states = await rpc("gitState", statusInput(paths.slice(i, i + 100), activity, prs, urgent))
    for (const state of states.states) next.set(state.directory, state)
  }
  return next
}

module.exports = { createData }
