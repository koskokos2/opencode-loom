const ui = require("@opencode/ui")

const { status } = require("./model")
const { savedValue } = require("./stores")
const { prMark } = require("./pr-mark")

/** @param {NonNullable<ReturnType<typeof status>>} kind */
function mark(kind) {
  if (kind === "running") return ui.loader({ size: 10 })
  if (kind === "unread") return ui.box({ w: 7, h: 7, radius: 4, fill: "#4c6ef5" }, [])
  const color = kind === "error" ? "status-danger" : "status-warning"
  return ui.icon("circle-exclamation", { size: 14, color })
}

/** @param {Folder} group @param {Set<string>} unread */
function summary(group, unread) {
  const found = new Set(group.items.map((item) => status(item, unread)))
  for (const kind of /** @type {const} */ (["waiting", "running", "unread", "error"])) {
    if (found.has(kind)) return [mark(kind)]
  }
  return []
}

/** @param {WindowContext} ctx @param {TreeData} data @param {(row:TreeRow,dialog:boolean)=>void} select @param {ReturnType<typeof import("./pr-reader").installReader>} reader */
function createStrip(ctx, data, select, reader) {
  const { Store, Menu } = ctx.services
  const enabled = savedValue(Store, "activityStrip", { shown: true })
  const style = savedValue(Store, "stripStyle", { by: "marks" })
  ctx.AddSetting({
    id: "strip-style",
    title: "Activity strip",
    description: "Jump to waiting, running or unread sessions and pull requests on local branches.",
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
  /** @param {Groups} model @param {Set<string>} unread */
  function collect(model, unread) {
    const { groups, pinned } = model
    const hidden = data.prefs.options().hidden
    /** @type {Record<string,{group:Folder,item:Item}[]>} */
    const by = { waiting: [], running: [], unread: [] }
    /** @param {Folder} group @param {Item} item */
    function add(group, item) {
      if (hidden.has(group.path)) return
      const kind = status(item, unread)
      if (kind && kind !== "error") by[kind].push({ group, item })
    }
    for (const entry of pinned) add(entry.group, entry.item)
    for (const group of groups) for (const item of group.items) add(group, item)
    const total = by.waiting.length + by.running.length + by.unread.length
    /** @type {Map<string,BranchPr>} */
    const prs = new Map()
    for (const [path, pr] of data.prs)
      if (
        !hidden.has(path) &&
        pr.state !== "merged" &&
        /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(pr.url)
      )
        prs.set(pr.url, pr)
    return { model, by, total, prs }
  }
  /** @type {ReturnType<typeof collect> | undefined} */
  let cached
  /** @param {Set<string>} unread */
  return (unread) => {
    if (!enabled.Get().shown) return []
    const model = data.groups()
    if (cached?.model !== model) cached = collect(model, unread)
    const { by, total, prs } = cached
    if (!total && !prs.size) return []
    const compact = total > (prs.size ? 6 : 8) || style.Get().by === "counts"
    const controls = []
    for (const kind of /** @type {const} */ (["waiting", "running", "unread"])) {
      const matches = by[kind]
      if (!matches.length) continue
      const counts = compact || matches.length > 3
      for (const { group, item } of counts ? matches.slice(0, 1) : matches) {
        const label = counts ? `${matches.length} ${kind}` : `${group.name}: ${item.title}`
        controls.push(
          ui.box(
            {
              key: counts ? "loom-only-" + kind : "loom-jump-" + item.id,
              role: "button",
              focusable: true,
              label,
              help: label,
              h: 20,
              px: 3,
              center: true,
              hover: "surface-hover",
              radius: 5,
              onPress: () => {
                if (counts) data.prefs.narrow(kind)
                else select({ key: item.id, group, item }, false)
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
    if (prs.size && !compact && total + prs.size <= 8 && prs.size <= 3) {
      for (const pr of prs.values()) {
        controls.push(
          ui.box(
            {
              key: `loom-strip-${pr.repo}#${pr.number}`,
              role: "button",
              focusable: true,
              label: `${pr.repo} #${pr.number} · ${pr.title}`,
              w: 20,
              h: 20,
              center: true,
              hover: "surface-hover",
              radius: 5,
              onPress: () => reader.open(pr),
            },
            [prMark(pr, reader.comments.label(pr))],
          ),
        )
      }
    } else if (prs.size)
      controls.push(
        ui.button({
          key: "loom-strip-prs",
          icon: "opencode-worktree-sidebar:loom-pr",
          text: String(prs.size),
          help: "Open and draft pull requests on local branches",
          variant: "ghost-muted",
          size: "small",
          onPress: () =>
            void Menu.OpenAsync({
              anchorKey: "loom-strip-prs",
              items: Array.from(prs, ([id, pr]) => ({ id, title: `${pr.repo} #${pr.number} · ${pr.title}` })),
            }).then((id) => {
              const pr = id && prs.get(id)
              if (pr) reader.open(pr)
            }),
        }),
      )
    return [
      ui.row(
        { key: "loom-activity", h: 22, pl: 5, pr: 3, mb: 4, w: "full", align: "center", gap: 6, clip: true },
        controls,
      ),
    ]
  }
}

module.exports = { createStrip, status, mark, summary }
