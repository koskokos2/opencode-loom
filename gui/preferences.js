const ui = require("@opencode/ui")
const { savedValue } = require("./stores")

/** @param {WindowContext} ctx @param {()=>void} invalidate */
function preferences(ctx, invalidate) {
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
    ctx.AddSetting({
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
    30: "30 days",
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
    ctx.AddSetting({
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
  ctx.AddSetting({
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
  const filtered = () => !!only || idle.Get().hide || empty.Get().hide
  /** @param {()=>void} recent @param {()=>void} options */
  async function filters(recent, options) {
    const id = await Menu.OpenAsync({
      anchorKey: "loom-filter-options",
      items: [
        { id: "searches", title: "Recent searches" },
        { kind: "separator" },
        { id: "idle", title: "Hide idle sessions", checked: idle.Get().hide },
        {
          id: "age",
          title: "Hide idle sessions after",
          children: Object.entries(ages).map(([days, title]) => ({
            id: "age-" + days,
            title,
            checked: idleAfter.Get().days === Number(days),
          })),
        },
        { id: "empty", title: "Hide idle folders", checked: empty.Get().hide },
        { id: "changes", title: "Ignore local changes", checked: ignore.Get().changes },
        { id: "ahead", title: "Ignore unpushed commits", checked: ignore.Get().ahead },
        { kind: "separator" },
        ...["waiting", "running", "unread"].map((kind) => ({
          id: kind,
          title: "Only " + kind,
          checked: only === kind,
        })),
        { kind: "separator" },
        { id: "reset", title: "Reset filters", enabled: filtered() },
        { kind: "separator" },
        { id: "options", title: "Sidebar actions", icon: "layout-left" },
      ],
    })
    if (id === "searches") recent()
    if (id === "options") options()
    if (id === "idle") idle.Set({ hide: !idle.Get().hide })
    if (id?.startsWith("age-") && Object.hasOwn(ages, id.slice(4))) {
      idleAfter.Set({ days: Number(id.slice(4)) })
      idle.Set({ hide: true })
    }
    if (id === "empty") empty.Set({ hide: !empty.Get().hide })
    if (id === "changes" || id === "ahead") {
      const on = !ignore.Get()[id]
      ignore.Set({ ...ignore.Get(), [id]: on })
      if (on) empty.Set({ hide: true })
    }
    if (id === "waiting" || id === "running" || id === "unread") narrow(id)
    if (id === "reset") {
      idle.Set({ hide: false })
      empty.Set({ hide: false })
      ignore.Set({ changes: false, ahead: false })
      narrow("")
    }
  }
  return {
    narrow,
    /** @param {()=>void} recent @param {()=>void} options */
    filterButton: (recent, options) =>
      ui.frame(
        {
          key: "loom-filter-options",
          role: "button",
          focusable: true,
          w: 24,
          h: 24,
          align: "center",
          justify: "center",
          radius: 5,
          hover: "surface-hover",
          label: "Filter sessions and folders",
          help: "Filter sessions and folders\nRight-click for sidebar actions",
          onPress: () => void filters(recent, options),
          onContextMenu: options,
        },
        [
          ui.icon("opencode-worktree-sidebar:loom-filter", { size: 16, color: "icon-base" }),
          ...(filtered() ? [ui.box({ pin: { top: 5, right: 5 }, w: 5, h: 5, radius: 3, fill: "#4c6ef5" }, [])] : []),
        ],
      ),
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
