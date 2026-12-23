const { pruneGroups } = require("./generated/folder-groups")

/** Takes folders that are gone out of their groups. While older sessions aren't loaded, the server says whether an
 * unlisted folder still has one.
 * @param {ServerService} server @param {StoreValue<{list:FolderGroup[]}>} saved
 * @param {{listed:()=>Set<string>,everListed:Set<string>,isDisposed:()=>boolean}} deps */
function groupCleanup(server, saved, { listed, everListed, isDisposed }) {
  /** Folders asked about since the folders were last read. @type {Set<string>} */
  const asked = new Set()
  /** Grouped folders that were listed before and aren't now. */
  function missing() {
    const members = saved.Get().list.flatMap((group) => group.members)
    if (!members.length) return []
    const known = listed()
    return members.filter((path) => !known.has(path) && everListed.has(path))
  }
  /** @param {string[]} gone */
  function remove(gone) {
    if (gone.length) saved.Set({ list: pruneGroups(saved.Get().list, (path) => !gone.includes(path)) })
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
  return {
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
