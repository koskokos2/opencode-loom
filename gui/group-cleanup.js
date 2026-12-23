const { addToGroup, groupOf, pruneGroups } = require("./generated/folder-groups")

/** Takes folders that are gone out of their groups. While older sessions aren't loaded, the server says whether an
 * unlisted folder still has one. A folder that is listed again while the window is open goes back to its group.
 * @param {ServerService} server @param {StoreValue<{list:FolderGroup[]}>} saved
 * @param {{listed:()=>Set<string>,everListed:Set<string>,isDisposed:()=>boolean}} deps */
function groupCleanup(server, saved, { listed, everListed, isDisposed }) {
  /** Folders asked about since the folders were last read. @type {Set<string>} */
  const asked = new Set()
  /** Groups that lost folders here, as they last were. `emptied` ones went with their last folder.
   * @type {Map<string,{group:FolderGroup,gone:Set<string>,emptied:boolean}>} */
  const reduced = new Map()
  /** Grouped folders that were listed before and aren't now. */
  function missing() {
    const members = saved.Get().list.flatMap((group) => group.members)
    if (!members.length) return []
    const known = listed()
    return members.filter((path) => !known.has(path) && everListed.has(path))
  }
  /** @param {string[]} gone */
  function remove(gone) {
    if (!gone.length) return
    const { list } = saved.Get()
    for (const group of list) {
      const lost = group.members.filter((path) => gone.includes(path))
      if (!lost.length) continue
      const earlier = reduced.get(group.id)?.gone ?? []
      const emptied = lost.length === group.members.length
      reduced.set(group.id, { group, gone: new Set([...earlier, ...lost]), emptied })
    }
    saved.Set({ list: pruneGroups(list, (path) => !gone.includes(path)) })
  }
  /** @param {string} path */
  async function ask(path) {
    asked.add(path)
    const query = "?limit=1&parentID=null&archived=false&directory=" + server.EncodeUri(path)
    const reply = await server
      .RequestAsync("GET", "/api/session" + query, undefined, { server: "local" })
      .catch(() => undefined)
    /** @type {unknown} */
    const page = reply?.ok ? reply.json : undefined
    const rows = page && typeof page === "object" && "data" in page ? page.data : undefined
    if (isDisposed() || !Array.isArray(rows) || rows.length) return
    remove(missing().filter((other) => other === path))
  }
  /** Puts folders that are listed again back in their group, unless the person ungrouped it or placed them elsewhere. */
  function restore() {
    if (!reduced.size) return
    const known = listed()
    const before = saved.Get().list
    let list = before
    for (const [id, entry] of reduced) {
      for (const path of entry.gone) {
        if (!known.has(path)) continue
        entry.gone.delete(path)
        if (groupOf(list, path)) continue
        if (list.some((group) => group.id === id)) list = addToGroup(list, id, [path])
        else if (entry.emptied) {
          list = [...list, { ...entry.group, members: [path] }]
          entry.emptied = false
        }
      }
      if (!entry.gone.size) reduced.delete(id)
    }
    if (list !== before) saved.Set({ list })
  }
  return {
    restore,
    /** @param {boolean} complete Whether every session is loaded. */
    run(complete) {
      if (complete) return remove(missing())
      if (server.IsLive()) for (const path of missing()) if (!asked.has(path)) void ask(path)
    },
    /** The folders were read again, so a folder may have gone since it was asked about. */
    reset: () => asked.clear(),
  }
}
module.exports = { groupCleanup }
