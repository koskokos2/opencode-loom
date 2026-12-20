// Keep host objects and layout measurements out of the row model. Paths are local
// worktree identities; a basename alone cannot distinguish two repos named "api".
/** @param {LocalSession[]} sessions @param {TabInfo[]} tabs @param {Project[]} projects @param {Pins} pins @returns {Groups} */
function groupSessions(sessions, tabs, projects, pins) {
  /** @type {Map<string,Folder>} */
  const folders = new Map()
  /** @param {string} directory @param {string} [project] */
  function folder(directory, project = "global") {
    const path = /^[A-Za-z]:[\\/]$/.test(directory) ? directory : directory.replace(/[\\/]+$/, "") || directory
    const existing = folders.get(path)
    if (existing) return existing
    const name = path.split(/[\\/]/).filter(Boolean).pop() || path || "No project"
    const group = { path, name, items: [], key: project + "\n" + path }
    folders.set(path, group)
    return group
  }
  for (const project of projects) for (const path of project.directories) folder(path, project.id)
  const local = new Set(pins.local)
  const global = new Set(pins.global)
  const pinned = []
  for (const s of sessions) {
    if (s.parentId || s.serverId !== "local") continue
    const group = folder(s.directory || "", s.projectId)
    const item = {
      id: s.id,
      title: s.title || "Untitled",
      updated: s.updated || 0,
      status: s.status,
      busy: s.busy,
      idle: s.idle,
      pinned: global.has(s.id) || local.has(s.id),
    }
    if (global.has(s.id)) pinned.push({ group, item })
    else group.items.push(item)
  }
  for (const group of folders.values()) {
    group.items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
  }
  for (const tab of tabs) {
    if (tab.kind !== "draft" || tab.server !== "local") continue
    folder(tab.directory || "").items.unshift({
      id: tab.id,
      title: tab.title || "New session",
      active: tab.active,
      updated: 0,
      draft: true,
    })
  }
  return {
    groups: Array.from(folders.values()).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    pinned: pinned.sort((a, b) => b.item.updated - a.item.updated),
  }
}

/** @param {Item} item @param {Set<string>} unread */
function status(item, unread) {
  if (item.status === "waiting-permission" || item.status === "waiting-question") return "waiting"
  if (item.busy || item.status === "busy") return "running"
  if (unread.has(item.id)) return "unread"
  if (item.status === "error") return "error"
  return undefined
}

/** @typedef {Pick<TreeOptions, "current" | "unread" | "cutoff" | "ignore" | "prs" | "groups" | "hidden" | "hideIdle">} IdleOptions */
/** @param {Item} item @param {IdleOptions} options */
function idleSession(item, options) {
  return (
    !item.draft &&
    !item.pinned &&
    item.id !== options.current &&
    !status(item, options.unread) &&
    (!options.cutoff || item.updated < options.cutoff)
  )
}

/** @param {string} path @param {Map<string,GitState>} git @param {IdleOptions} options */
function idleCheckout(path, git, options) {
  const state = git.get(path)
  const pr = options.prs?.get(path)
  return (
    (!state?.changes || options.ignore.changes) &&
    (!state?.ahead || options.ignore.ahead) &&
    (!pr || pr.state === "merged")
  )
}

// Count candidates before search, folding and per-folder limits. Globally
// pinned sessions already live outside their original folder.
/** @param {Groups} model @param {Map<string,GitState>} git @param {IdleOptions} options */
function idleCounts(model, git, options) {
  const grouped = new Set(options.groups.flatMap((group) => group.members))
  let sessions = 0,
    folders = 0
  for (const group of model.groups) {
    if (options.hidden.has(group.path)) continue
    let idle = 0
    for (const item of group.items) if (idleSession(item, options)) idle++
    sessions += idle
    const shown = group.items.length - (options.hideIdle ? idle : 0)
    if (!shown && !grouped.has(group.path) && idleCheckout(group.path, git, options)) folders++
  }
  return { sessions, folders }
}

/** @param {Groups} model @param {Map<string,GitState>} git @param {Set<string>} closed @param {string} filter @param {TreeOptions} options */
function visibleRows(model, git, closed, filter, options) {
  /** @type {TreeRow[]} */
  const rows = []
  /** @type {number[]} */
  const sessions = []
  /** @param {Folder} group @param {Item} item */
  function add(group, item) {
    sessions.push(rows.length)
    rows.push({ key: "session-" + item.id, group, item, flat: options.recent })
  }
  /** @type {Map<string,FolderGroup>} */
  const membership = new Map()
  for (const collection of options.groups) for (const path of collection.members) membership.set(path, collection)
  const narrow = !!options.only
  /** @param {Item} item */
  function include(item) {
    if (narrow) return status(item, options.unread) === options.only
    return !!filter || !options.hideIdle || !idleSession(item, options)
  }
  /** @param {Folder} group */
  function matches(group) {
    const state = git.get(group.path)
    const branch = state?.branch || state?.head?.slice(0, 8) || ""
    return (
      group.name.toLowerCase().includes(filter) ||
      branch.toLowerCase().includes(filter) ||
      (/^#\d+$/.test(filter) && options.prs?.get(group.path)?.number === Number(filter.slice(1))) ||
      membership.get(group.path)?.name.toLowerCase().includes(filter)
    )
  }
  for (const { group, item } of model.pinned) {
    if (options.hidden.has(group.path) || !include(item)) continue
    if (!filter || matches(group) || item.title.toLowerCase().includes(filter)) {
      add(group, item)
      rows[rows.length - 1].global = true
    }
  }
  /** @param {Item} item */
  function rank(item) {
    if (item.draft) return -2
    if (item.pinned) return -1
    if (item.status === "waiting-permission" || item.status === "waiting-question") return 0
    if (options.unread.has(item.id)) return 1
    if (item.busy || item.status === "busy") return 2
    return 3
  }
  const folders = model.groups.filter((group) => !options.hidden.has(group.path))
  if (options.recent) {
    const flat = folders.flatMap((group) => {
      const all = !filter || matches(group)
      return group.items
        .filter((item) => include(item) && (all || item.title.toLowerCase().includes(filter)))
        .map((item) => ({ group, item }))
    })
    flat.sort((a, b) => Number(!!b.item.draft) - Number(!!a.item.draft) || b.item.updated - a.item.updated)
    for (const { group, item } of flat) add(group, item)
    return { rows, sessions }
  }
  /** @type {Map<string,number>} */
  const updated = new Map()
  if (options.recentFolders)
    for (const folder of folders)
      updated.set(
        folder.path,
        folder.items.reduce((t, s) => Math.max(t, s.updated), 0),
      )
  if (options.groups.length || options.recentFolders)
    folders.sort((a, b) => {
      const left = membership.get(a.path)
      const right = membership.get(b.path)
      if (left !== right)
        return (right?.created ?? -1) - (left?.created ?? -1) || (left?.id || "").localeCompare(right?.id || "")
      return (updated.get(b.path) || 0) - (updated.get(a.path) || 0)
    })
  let last = ""
  for (const group of folders) {
    const all = !filter || matches(group)
    const items =
      all && !narrow && !options.hideIdle
        ? group.items
        : group.items.filter((item) => include(item) && (all || item.title.toLowerCase().includes(filter)))
    if ((!all || narrow) && !items.length) continue
    const collection = membership.get(group.path)
    if (!filter && !collection && !items.length && options.hideEmpty && idleCheckout(group.path, git, options)) continue
    if (collection) {
      const key = "group\n" + collection.id
      const open = narrow || !!filter || !closed.has(key)
      if (last !== key) rows.push({ key, group, collection, open })
      last = key
      if (!open) continue
    }
    const open = narrow || !!filter || !(closed.has(group.key) || closed.has(group.path))
    const start = rows.length
    rows.push({ key: "dir-" + group.path, group, open, rail: collection?.color })
    if (!open) continue
    const sorted = options.byStatus ? [...items].sort((a, b) => rank(a) - rank(b) || b.updated - a.updated) : items
    const limit = options.limits.get(group.path) ?? options.limit
    let count = 0
    let more = 0
    let hiddenWaiting = false
    let hiddenUnread = 0
    for (const item of sorted) {
      if (
        !filter &&
        !narrow &&
        limit &&
        !item.draft &&
        !item.pinned &&
        ++count > limit &&
        item.id !== options.current
      ) {
        more++
        if (item.status === "waiting-question" || item.status === "waiting-permission") hiddenWaiting = true
        if (options.unread.has(item.id)) hiddenUnread++
      } else add(group, item)
    }
    if (!filter && !narrow && (more || limit > options.limit))
      rows.push({
        key: "more-" + group.path,
        group,
        more,
        hiddenWaiting,
        hiddenUnread,
        canReduce: limit > options.limit,
      })
    if (collection) for (let i = start + 1; i < rows.length; i++) rows[i].rail = collection.color
  }
  return { rows, sessions }
}

// data.groups() keeps the same model until a session, checkout, filter,
// preference or row limit changes. Resize and timer redraws can reuse it.
// Keep just the latest query per surface and don't cache a moving idle cutoff.
/** @param {TreeData} data @param {Map<string,number>} limits */
function rowSelector(data, limits) {
  /** @type {Map<boolean,{filter:string,current?:string,list:ReturnType<typeof visibleRows>,unread:Set<string>}>} */
  const previous = new Map()
  /** @type {Groups | undefined} */
  let model
  /** @param {string} filter @param {boolean} dialog @param {string} [current] */
  return (filter, dialog, current) => {
    const groups = data.groups()
    if (model !== groups) {
      model = groups
      previous.clear()
    }
    const sidebar = dialog ? undefined : data.prefs.sidebar()
    const saved = previous.get(dialog)
    if (saved && saved.filter === filter && saved.current === current && !(sidebar?.hideIdle && sidebar.cutoff))
      return saved
    const unread = data.unread()
    const list = visibleRows(groups, data.git, new Set(data.tree.Get().collapsed), filter, {
      ...data.prefs.options(),
      prs: data.prs,
      ...(sidebar || { ignore: { changes: false, ahead: false } }),
      current,
      limits,
      unread,
    })
    const result = { filter, current, list, unread }
    previous.set(dialog, result)
    return result
  }
}

module.exports = { groupSessions, visibleRows, rowSelector, status, idleCounts }
