// Keep host objects and layout measurements out of the row model. Paths are local
// worktree identities; a basename alone cannot distinguish two repos named "api".
/** @param {LocalSession[]} sessions @param {TabInfo[]} tabs @param {string[]} directories @param {Pins} pins @returns {Groups} */
function groupSessions(sessions, tabs, directories, pins) {
  /** @type {Map<string,Folder>} */
  const folders = new Map()
  /** @param {string} path */
  function folder(path) {
    const existing = folders.get(path)
    if (existing) return existing
    const name = path.split(/[\\/]/).filter(Boolean).pop() || path || "No project"
    const group = { path, name, items: [] }
    folders.set(path, group)
    return group
  }
  for (const path of directories) folder(path)
  const local = new Set(pins.local)
  const global = new Set(pins.global)
  const pinned = []
  for (const s of sessions) {
    if (s.parentId || s.serverId !== "local") continue
    const group = folder(s.directory || "")
    const item = {
      id: s.id,
      title: s.title || "Untitled",
      updated: s.updated || 0,
      status: s.status,
      busy: s.busy,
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

/** @param {Groups} model @param {Map<string,GitState>} git @param {Set<string>} closed @param {string} filter */
function visibleRows(model, git, closed, filter) {
  /** @type {TreeRow[]} */
  const rows = []
  /** @type {number[]} */
  const sessions = []
  /** @param {Folder} group @param {Item} item */
  function add(group, item) {
    sessions.push(rows.length)
    rows.push({ key: "session-" + item.id, group, item })
  }
  /** @param {Folder} group */
  function matches(group) {
    const branch = git.get(group.path)?.branch || ""
    return group.name.toLowerCase().includes(filter) || branch.toLowerCase().includes(filter)
  }
  for (const { group, item } of model.pinned) {
    if (!filter || matches(group) || item.title.toLowerCase().includes(filter)) add(group, item)
  }
  for (const group of model.groups) {
    const all = !filter || matches(group)
    const items = all ? group.items : group.items.filter((item) => item.title.toLowerCase().includes(filter))
    if (!all && !items.length) continue
    const open = !!filter || !closed.has(group.path)
    rows.push({ key: "dir-" + group.path, group, open })
    if (open) for (const item of items) add(group, item)
  }
  return { rows, sessions }
}

module.exports = { groupSessions, visibleRows }
