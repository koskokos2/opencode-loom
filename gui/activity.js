const ui = require("@opencode/ui")

const { status } = require("./model")
const { savedValue } = require("./stores")
const { prMark } = require("./pr-mark")
const { dot } = require("./pr-dashboard-model")
const { foldedGroups } = require("./activity-layout")

/** @param {string} kind @param {number} count */
function activityLabel(kind, count) {
  return `${count} ${kind === "waiting" ? "waiting for you" : kind}`
}

/** @param {string} kind @param {number} count @param {()=>void} clear */
function filterBar(kind, count, clear) {
  return ui.row({ w: "full", px: 8, h: 26, mb: 4, gap: 8, align: "center", radius: 6, fill: "#4f94f424" }, [
    ui.text(activityLabel(kind, count), { key: "loom-only-label", size: 12, grow: 1, minW: 0, truncate: true }),
    ui.box(
      { key: "loom-clear-only", role: "button", focusable: true, label: "Show all", hoverGroup: true, onPress: clear },
      [ui.text("Show all", { size: 12, color: "text-muted", hoverGroupColor: "text-strong" })],
    ),
  ])
}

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

/** @param {WindowContext} ctx @param {TreeData} data @param {(row:TreeRow,dialog:boolean)=>void} select
 * @param {ReturnType<typeof import("./pr-reader").installReader>} reader
 * @param {ReturnType<typeof import("./session-actions").sessionActions>["menu"]} sessionMenu */
function createStrip(ctx, data, select, reader, sessionMenu) {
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
  /** @param {Set<string>} unread @param {number} width */
  return (unread, width) => {
    if (!enabled.Get().shown) return []
    const model = data.groups()
    if (cached?.model !== model) cached = collect(model, unread)
    const { by, total, prs } = cached
    if (!total && !prs.size) return []
    const folded = foldedGroups(
      { waiting: by.waiting.length, running: by.running.length, unread: by.unread.length, pr: prs.size },
      style.Get().by === "counts",
      width - 8,
    )
    const active = data.prefs.sidebar().only
    const controls = []
    for (const kind of /** @type {const} */ (["waiting", "running", "unread"])) {
      const matches = by[kind]
      if (!matches.length) continue
      const counts = folded.has(kind)
      /** @param {{group:Folder,item:Item}} target */
      function open(target) {
        if (data.prefs.sidebar().only) data.prefs.narrow("")
        select({ ...target, key: target.item.id }, false)
      }
      const buttons = []
      for (const { group, item } of counts ? matches.slice(0, 1) : matches) {
        const label = counts ? activityLabel(kind, matches.length) : `${group.name}: ${item.title}`
        const help = counts
          ? [label, ...matches.slice(0, 8).map(({ item: s, group: g }) => `${s.title} · ${g.name}`)].join("\n")
          : label
        buttons.push(
          ui.frame(
            {
              key: counts ? "loom-only-" + kind : "loom-jump-" + item.id,
              role: "button",
              focusable: true,
              label,
              help,
              helpSide: "top",
              fill: active === kind ? "#4f94f43d" : undefined,
              h: 20,
              px: 3,
              align: "center",
              justify: "center",
              hover: "surface-hover",
              radius: 5,
              onPress: () => {
                if (counts && matches.length > 1) data.prefs.narrow(kind)
                else open({ group, item })
              },
              onContextMenu: (e) => {
                if (!counts) return void sessionMenu(e, item, group, unread.has(item.id), false)
                void Menu.OpenAsync({
                  x: e.x,
                  y: e.y,
                  items: matches.map(({ group: g, item: s }) => ({ id: s.id, title: s.title, detail: g.name })),
                }).then((id) => {
                  const target = matches.find((row) => row.item.id === id)
                  if (target) open(target)
                })
              },
            },
            [
              ui.row({ align: "center", gap: 3 }, [
                kind === "waiting" ? ui.icon("circle-exclamation", { size: 12, color: "status-warning" }) : mark(kind),
                ...(counts ? [ui.text(String(matches.length), { size: 11, color: "text-muted" })] : []),
              ]),
            ],
          ),
        )
      }
      controls.push(ui.row({ align: "center" }, buttons))
    }
    if (prs.size && !folded.has("pr")) {
      const buttons = []
      for (const pr of prs.values()) {
        buttons.push(
          ui.frame(
            {
              key: `loom-strip-${pr.repo}#${pr.number}`,
              role: "button",
              focusable: true,
              label: `${pr.repo} #${pr.number} · ${pr.title}`,
              w: 20,
              h: 20,
              align: "center",
              justify: "center",
              hover: "surface-hover",
              radius: 5,
              onPress: () => reader.open(pr),
              onContextMenu: (e) => void reader.markMenu(pr, e),
            },
            [prMark(pr, reader.comments.label(pr))],
          ),
        )
      }
      controls.push(ui.row({ align: "center" }, buttons))
    } else if (prs.size) {
      const states = new Set(Array.from(prs.values(), (pr) => dot(pr, reader.comments.label(pr))))
      const color = /** @type {const} */ (["status-danger", "status-info", "status-warning", "status-success"]).find(
        (state) => states.has(state),
      )
      controls.push(
        ui.row(
          {
            key: "loom-strip-prs",
            role: "button",
            focusable: true,
            label: `${prs.size} pull requests`,
            help: Array.from(prs.values())
              .slice(0, 8)
              .map((pr) => `${pr.repo} #${pr.number} · ${pr.title}`)
              .join("\n"),
            h: 20,
            px: 3,
            gap: 4,
            align: "center",
            radius: 5,
            hover: "surface-hover",
            onPress: () =>
              void Menu.OpenAsync({
                anchorKey: "loom-strip-prs",
                items: Array.from(prs, ([id, pr]) => ({ id, title: `${pr.repo} #${pr.number} · ${pr.title}` })),
              }).then((id) => {
                const pr = id && prs.get(id)
                if (pr) reader.open(pr)
              }),
          },
          [
            ui.box({ w: 14, h: 14 }, [
              ui.icon("opencode-worktree-sidebar:loom-pr", { size: 14, color: "status-success" }),
              ...(color ? [ui.box({ pin: { right: -2, bottom: -2 }, w: 5, h: 5, radius: 3, fill: color }, [])] : []),
            ]),
            ui.text(String(prs.size), { size: 11, color: "text-muted" }),
          ],
        ),
      )
    }
    return [
      ui.row(
        {
          key: "loom-activity",
          h: 22,
          pl: 5,
          pr: 3,
          mb: 4,
          w: "full",
          align: "center",
          gap: width < 148 ? 2 : 6,
          clip: true,
          scrollX: width < 148,
        },
        controls,
      ),
    ]
  }
}

module.exports = { createStrip, status, mark, summary, filterBar }
