const ui = require("@opencode/ui")
const { savedValue } = require("./stores")
const { addSetting } = require("./settings-page")

/** `shown` receives the folders brought back from Hidden folders.
 * @param {WindowContext} ctx @param {()=>void} invalidate @param {(paths:string[])=>void} shown */
function preferences(ctx, invalidate, shown) {
  const { Store, Menu } = ctx.services
  const folderOrder = savedValue(Store, "folderOrder", { by: "name" })
  const sessionOrder = savedValue(Store, "sessionOrder", { by: "recent" })
  const layout = savedValue(Store, "layout", { by: "folders" })
  const perFolder = savedValue(Store, "perFolder", { count: 5 })
  const folderSize = savedValue(Store, "folderSize", { px: 14 })
  const branch = savedValue(Store, "branchLine", { shown: true })
  const counts = savedValue(Store, "gitLine", { shown: true })
  const afterArchive = savedValue(Store, "afterArchive", { go: "previous" })
  const idle = savedValue(Store, "idleSessions", { hide: false })
  const idleAfter = savedValue(Store, "idleAfter", { days: 0 })
  const empty = savedValue(Store, "idleFolders", { hide: false })
  const ignore = savedValue(Store, "idleFolderIgnore", { changes: false, ahead: false })
  let only = ""
  const clear = savedValue(Store, "sidebarSearchClear", { after: "open" })
  /** @type {StoreValue<{hidden:string[]}>} */
  const folders = savedValue(Store, "folders", { hidden: [] })
  /** @type {StoreValue<{list:FolderGroup[]}>} */
  const groups = savedValue(Store, "folderGroups", { list: [] })
  let concealed = folders.Get().hidden
  folders.Changed.Connect(() => {
    const { hidden } = folders.Get()
    shown(concealed.filter((path) => !hidden.includes(path)))
    concealed = hidden
  })
  for (const store of [
    folderOrder,
    sessionOrder,
    layout,
    perFolder,
    branch,
    counts,
    folderSize,
    folders,
    groups,
    idle,
    idleAfter,
    empty,
    ignore,
  ])
    store.Changed.Connect(invalidate)
  /** @param {string} id @param {string} title @param {()=>string} get @param {(value:string)=>void} set @param {Record<string,string>} choices */
  function select(id, title, get, set, choices) {
    const options = Object.entries(choices).map(([value, label]) => ({ value, label }))
    addSetting(ctx, {
      id,
      title,
      keywords: "Loom sidebar worktrees",
      render: () =>
        ui.select({
          key: "loom-" + id,
          label: title,
          options,
          value: get(),
          onChange: ({ value }) => {
            if (value && Object.hasOwn(choices, value)) set(value)
          },
        }),
    })
  }
  const ages = {
    0: "As soon as read",
    1: "1 day",
    3: "3 days",
    7: "1 week",
    14: "2 weeks",
    21: "3 weeks",
    30: "1 month",
  }
  select(
    "idle-after",
    "Hide idle sessions after",
    () => String(idleAfter.Get().days),
    (days) => idleAfter.Set({ days: Number(days) }),
    ages,
  )
  select(
    "layout",
    "Show sessions",
    () => layout.Get().by,
    (by) => layout.Set({ by }),
    { folders: "By folder", sessions: "Most recent" },
  )
  select(
    "folder-order",
    "Folder order",
    () => folderOrder.Get().by,
    (by) => folderOrder.Set({ by }),
    { name: "Name", recent: "Most recent" },
  )
  select(
    "session-order",
    "Session order",
    () => sessionOrder.Get().by,
    (by) => sessionOrder.Set({ by }),
    { recent: "Most recent", status: "Status" },
  )
  select(
    "folder-size",
    "Folder text size",
    () => String(folderSize.Get().px),
    (px) => folderSize.Set({ px: Number(px) }),
    { 12: "12", 13: "13", 14: "14", 15: "15", 16: "16" },
  )
  select(
    "limit",
    "Sessions per folder",
    () => String(perFolder.Get().count),
    (count) => perFolder.Set({ count: Number(count) }),
    { 3: "3", 5: "5", 10: "10", 20: "20", 0: "All" },
  )
  select(
    "search-clear",
    "Clear sidebar search",
    () => clear.Get().after,
    (after) => clear.Set({ after }),
    { open: "On open", "10s": "After 10 seconds", "30s": "After 30 seconds", "1m": "After 1 minute", never: "Never" },
  )
  select(
    "after-archive",
    "After archiving the open session",
    () => afterArchive.Get().go,
    (go) => afterArchive.Set({ go }),
    {
      previous: "Previous session",
      next: "Next in folder",
      stay: "Stay here",
    },
  )
  for (const [id, title, store] of /** @type {const} */ ([
    ["branch-line", "Show branch", branch],
    ["git-line", "Show Git counts", counts],
  ]))
    addSetting(ctx, {
      id,
      title,
      render: () =>
        ui.switch({
          label: title,
          checked: store.Get().shown,
          onChange: () => store.Set({ shown: !store.Get().shown }),
        }),
    })
  /** @param {string} path */
  function hide(path) {
    folders.Set({ hidden: Array.from(new Set([...folders.Get().hidden, path])) })
  }
  async function restore(fromSidebar = false) {
    const hidden = folders.Get().hidden
    if (!hidden.length) {
      await ctx.services.Dialog.AlertAsync({ title: "No hidden folders" })
      return
    }
    const id = await Menu.OpenAsync({
      ...(fromSidebar ? { anchorKey: "loom-filter-options" } : { x: 60, y: 70 }),
      items: [{ id: "all", title: "Show all folders" }, ...hidden.map((path, i) => ({ id: String(i), title: path }))],
    })
    if (id !== null)
      folders.Set({ hidden: folders.Get().hidden.filter((path) => id !== "all" && path !== hidden[Number(id)]) })
  }
  ctx.AddCommand({ id: "hidden-folders", title: "Loom: Hidden folders", run: () => void restore() })
  addSetting(ctx, {
    id: "hidden-folders",
    title: "Hidden folders",
    description: "Show a hidden folder in the sidebar and Sessions again.",
    keywords: "Loom restore worktree",
    render: () => {
      const paths = folders.Get().hidden
      if (!paths.length) return ui.text("None", { size: 13, color: "text-muted" })
      return ui.select({
        key: "loom-hidden-folders",
        label: "Hidden folders",
        value: "",
        options: [
          { value: "", label: `Show folder (${paths.length})` },
          { value: "all", label: "Show all folders" },
          ...paths.map((label) => ({ label, value: "folder:" + label })),
        ],
        onChange: ({ value }) => {
          if (!value) return
          const selected = new Set(paths.filter((path) => value === "all" || value === "folder:" + path))
          folders.Set({ hidden: folders.Get().hidden.filter((path) => !selected.has(path)) })
        },
      })
    },
  })
  /** @param {string} kind */
  function narrow(kind) {
    only = only === kind ? "" : kind
    invalidate()
  }
  /** Drops the activity filter without a redraw, for use while the model rebuilds. */
  function clearOnly() {
    only = ""
  }
  const filtered = () => !!only || idle.Get().hide || empty.Get().hide
  const filters = {
    filtered,
    ages,
    days: () => idleAfter.Get().days,
    toggleIdle: () => idle.Set({ hide: !idle.Get().hide }),
    toggleFolders: () => empty.Set({ hide: !empty.Get().hide }),
    /** @param {number} days */
    after(days) {
      idleAfter.Set({ days })
      idle.Set({ hide: true })
    },
    /** @param {"changes" | "ahead"} id */
    toggleIgnore(id) {
      const on = !ignore.Get()[id]
      ignore.Set({ ...ignore.Get(), [id]: on })
      if (on) empty.Set({ hide: true })
    },
    reset() {
      idle.Set({ hide: false })
      empty.Set({ hide: false })
      ignore.Set({ changes: false, ahead: false })
      narrow("")
    },
  }
  return {
    narrow,
    clearOnly,
    filters,
    sidebar: () => ({
      only,
      hideIdle: idle.Get().hide,
      hideEmpty: empty.Get().hide,
      ignore: ignore.Get(),
      cutoff: idleAfter.Get().days ? ctx.services.System.Now() - idleAfter.Get().days * 86400000 : 0,
    }),
    counts,
    afterArchive,
    perFolder,
    groups,
    hide,
    restore,
    branch,
    clear,
    folderSize,
    options: () => ({
      limit: Math.max(0, perFolder.Get().count),
      recent: layout.Get().by === "sessions",
      hidden: new Set(folders.Get().hidden),
      recentFolders: folderOrder.Get().by === "recent",
      byStatus: sessionOrder.Get().by === "status",
      groups: groups.Get().list,
    }),
  }
}

module.exports = { preferences }
