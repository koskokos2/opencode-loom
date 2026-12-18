const ui = require("@opencode/ui")

/** @param {Item} item @param {Set<string>} unread */
function status(item, unread) {
  if (item.status === "waiting-permission" || item.status === "waiting-question") return "waiting"
  if (item.busy || item.status === "busy") return "running"
  if (unread.has(item.id)) return "unread"
  if (item.status === "error") return "error"
  return undefined
}

/** @param {NonNullable<ReturnType<typeof status>>} kind */
function mark(kind) {
  if (kind === "running") return ui.loader({ size: 13 })
  if (kind === "unread") return ui.text("●", { size: 9 })
  const color = kind === "error" ? "status-danger" : "status-warning"
  return ui.box({ w: 13, h: 13, center: true, border: color, radius: 7 }, [
    ui.text("!", { size: 10, weight: "semibold", color }),
  ])
}

/** @param {Folder} group @param {Set<string>} unread */
function summary(group, unread) {
  const found = new Set(group.items.map((item) => status(item, unread)))
  for (const kind of /** @type {const} */ (["waiting", "running", "unread", "error"])) {
    if (found.has(kind)) return [mark(kind)]
  }
  return []
}

/** @param {WindowContext} ctx @param {TreeData} data @param {(row:TreeRow,dialog:boolean)=>void} select */
function createStrip(ctx, data, select) {
  const enabled = ctx.services.Store.Value("activityStrip", { shown: true })
  const style = ctx.services.Store.Value("stripStyle", { by: "marks" })
  ctx.AddSetting({
    id: "strip-style",
    title: "Activity strip",
    description: "Jump to waiting, running or unread sessions.",
    render: () =>
      ui.select({
        label: "Activity strip",
        value: enabled.Get().shown ? style.Get().by : "off",
        options: [
          { value: "marks", label: "Marks" },
          { value: "counts", label: "Counts" },
          { value: "off", label: "Off" },
        ],
        onChange: ({ value }) => {
          enabled.Set({ shown: value !== "off" })
          if (value === "marks" || value === "counts") style.Set({ by: value })
        },
      }),
  })
  /** @param {Set<string>} unread */
  return (unread) => {
    if (!enabled.Get().shown) return []
    const { groups, pinned } = data.groups()
    /** @type {Record<string,{group:Folder,item:Item}[]>} */
    const by = { waiting: [], running: [], unread: [] }
    /** @param {Folder} group @param {Item} item */
    function add(group, item) {
      const kind = status(item, unread)
      if (kind && kind !== "error") by[kind].push({ group, item })
    }
    for (const entry of pinned) add(entry.group, entry.item)
    for (const group of groups) for (const item of group.items) add(group, item)
    const total = by.waiting.length + by.running.length + by.unread.length
    if (!total) return []
    const counts = total > 8 || style.Get().by === "counts"
    const controls = []
    for (const kind of /** @type {const} */ (["waiting", "running", "unread"])) {
      const matches = by[kind]
      if (!matches.length) continue
      for (const { group, item } of counts ? matches.slice(0, 1) : matches) {
        const label = counts ? `${matches.length} ${kind}` : `${group.name}: ${item.title}`
        controls.push(
          ui.box(
            {
              key: "loom-jump-" + item.id,
              role: "button",
              focusable: true,
              label,
              help: label,
              h: 22,
              px: 5,
              center: true,
              hover: "surface-hover",
              radius: 5,
              onPress: () => {
                const current = ctx.services.Sessions.Routed()?.id
                const index = counts ? matches.findIndex((entry) => entry.item.id === current) : -1
                const target = counts ? matches[(index + 1) % matches.length] : { group, item }
                select({ key: target.item.id, ...target }, false)
              },
            },
            [
              ui.row({ align: "center", gap: 4 }, [
                mark(kind),
                ...(counts ? [ui.text(String(matches.length), { size: 12 })] : []),
              ]),
            ],
          ),
        )
      }
    }
    return [ui.row({ key: "loom-activity", h: 25, w: "full", align: "center", gap: 1, clip: true }, controls)]
  }
}

module.exports = { createStrip, status, mark, summary }
