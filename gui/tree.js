const ui = require("@opencode/ui")
const { visibleRows } = require("./model")
const { sessionActions } = require("./session-actions")
const { createStrip, status, mark, summary } = require("./activity")

/** @param {WindowContext} ctx @param {TreeData} data */
function createTree(ctx, data) {
  const { Tabs, Sessions, Dialog, Menu } = ctx.services
  const search = ctx.CreateEditor()
  const popup = ctx.CreateEditor()
  /** @type {Map<Editor,{index:number,count:number,filter:string}>} */
  const cursor = new Map()
  const changed = ctx.CreateSignal()
  const perform = sessionActions(ctx, data)
  const strip = createStrip(ctx, data, select)
  /** @type {StoreValue<{queries:string[]}>} */
  const history = ctx.services.Store.Value("sidebarSearchHistory", { queries: [] })
  for (const editor of [search, popup]) {
    const state = { index: 0, count: 0, filter: "" }
    cursor.set(editor, state)
    editor.KeyPressed.Connect((key) => {
      if (key === "Escape") return editor.SetText("")
      if (editor === search && !editor.Text() && key === "ArrowUp")
        return editor.SetText(history.Get().queries[0] || "")
      if (state.count) state.index = (state.index + (key === "ArrowUp" ? -1 : 1) + state.count) % state.count
      changed.Fire()
    })
  }
  function open() {
    popup.SetText("")
    Dialog.Open("switcher")
    task.delay(0.05, () => {
      if (Dialog.IsOpen("switcher")) popup.Focus()
    })
  }
  /** @param {Folder} group @param {boolean} [forceOpen] */
  function expand(group, forceOpen) {
    const closed = new Set(data.tree.Get().collapsed)
    if (forceOpen || closed.has(group.path)) closed.delete(group.path)
    else closed.add(group.path)
    data.tree.Set({ collapsed: Array.from(closed) })
  }
  /** @param {string} id @param {boolean} unread */
  function read(id, unread) {
    const ids = new Set(data.marks.Get().unread)
    if (unread) ids.add(id)
    else ids.delete(id)
    data.marks.Set({ unread: Array.from(ids) })
  }
  /** @param {TreeRow | undefined} row @param {boolean} dialog */
  function select(row, dialog) {
    if (!row?.item) return
    const { group, item } = row
    if (dialog) Dialog.Close()
    else {
      const query = search.Text().trim()
      if (query) history.Set({ queries: [query, ...history.Get().queries.filter((q) => q !== query)].slice(0, 100) })
      search.SetText("")
    }
    expand(group, true)
    if (item.draft) Tabs.Focus(item.id)
    else {
      read(item.id, false)
      Tabs.Open({ sessionId: item.id, server: "local" })
    }
  }
  /** @param {string} filter */
  const filtered = (filter) => visibleRows(data.groups(), data.git, new Set(data.tree.Get().collapsed), filter)
  /** @param {number} step */
  function move(step) {
    const { rows, sessions } = filtered(search.Text().trim().toLowerCase())
    if (!sessions.length) return
    const current = Sessions.Routed()
    const index = sessions.findIndex((i) => {
      const item = rows[i].item
      return item?.draft ? item.active : item?.id === current?.id
    })
    const start = index < 0 && step < 0 ? 0 : index
    select(rows[sessions[(start + step + sessions.length) % sessions.length]], false)
  }
  /** @param {UiEvent} e @param {Item} item @param {boolean} unread @param {boolean} dialog */
  async function sessionMenu(e, item, unread, dialog) {
    const id = await Menu.OpenAsync({
      x: e.x,
      y: e.y,
      items: [
        { id: "read", title: unread ? "Mark read" : "Mark unread" },
        ...(ctx.services.Server.IsLive()
          ? [
              { id: "rename", title: "Rename" },
              { id: "fork", title: "Fork" },
              { id: "archive", title: "Archive" },
            ]
          : []),
        { id: "local", title: "Pin to folder" },
        { id: "global", title: "Pin to sidebar" },
        ...(item.pinned ? [{ id: "unpin", title: "Unpin" }] : []),
      ],
    })
    if (id === "read") read(item.id, !unread)
    if (id === "fork" || id === "rename" || id === "archive") await perform(id, item, dialog)
    if (id !== "local" && id !== "global" && id !== "unpin") return
    const pins = data.pins.Get()
    const next = { local: pins.local.filter((s) => s !== item.id), global: pins.global.filter((s) => s !== item.id) }
    if (id !== "unpin") next[id].push(item.id)
    data.pins.Set(next)
  }
  /** @param {TreeRow} row @param {boolean} dialog @param {Set<string>} unread */
  function folderRow(row, dialog, unread) {
    const { group, open: expanded } = row
    const state = data.git.get(group.path)
    const branch = state?.branch || state?.head?.slice(0, 8)
    const details = []
    if (branch && state) {
      details.push(
        ui.icon("branch", { size: 13, color: "icon-base" }),
        ui.text(branch, { size: 12, color: "text-muted", grow: 1, truncate: true, minW: 0 }),
      )
      /** @type {[string,number | undefined][]} */
      const counts = [
        ["↓", state.behind],
        ["↑", state.ahead],
        ["✱ ", state.changes],
      ]
      for (const [symbol, count] of counts) {
        if (count) details.push(ui.text(`${symbol}${count}`, { size: 11.5, color: "text-weak" }))
      }
    }
    const draft = () => {
      if (dialog) Dialog.Close()
      expand(group, true)
      Tabs.Open({ directory: group.path, server: "local" })
    }
    return ui.col({ w: "full", pt: 7 }, [
      ui.frame(
        {
          direction: "row",
          align: "center",
          w: "full",
          h: branch ? 44 : 28,
          radius: 6,
          hover: "surface-hover",
          key: "loom-" + row.key,
          pl: 4,
          gap: 3,
          role: "button",
          label: group.name,
          help: group.path,
          focusable: true,
          onPress: () => expand(group),
          onContextMenu: (e) => {
            void Menu.OpenAsync({
              x: e.x,
              y: e.y,
              items: [
                { id: "new", title: "New session" },
                { id: "toggle", title: expanded ? "Collapse folder" : "Expand folder" },
                { id: "refresh", title: "Refresh Git status" },
              ],
            }).then((id) => {
              if (id === "new") draft()
              if (id === "toggle") expand(group)
              if (id === "refresh") void data.refresh()
            })
          },
        },
        [
          ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-base" }),
          ui.col({ grow: 1, minW: 0, gap: 2 }, [
            ui.row({ align: "center", gap: 6, w: "full" }, [
              ui.icon(expanded ? "folder-open" : "folder", { size: 15, color: "icon-base" }),
              ui.text(group.name, {
                size: 13.5,
                color: "text-strong",
                weight: "semibold",
                grow: 1,
                minW: 0,
                truncate: true,
              }),
            ]),
            ...(branch ? [ui.row({ pl: 21, w: "full", align: "center", gap: 4 }, details)] : []),
          ]),
          ...(expanded ? [] : summary(group, unread)),
          ui.iconButton({
            key: "loom-add-" + group.path,
            icon: "plus",
            label: "New session in " + group.name,
            size: "small",
            variant: "ghost-muted",
            onPress: draft,
          }),
        ],
      ),
    ])
  }
  /** @param {TreeRow} row @param {Item} item @param {boolean} dialog @param {boolean} active @param {Set<string>} marks */
  function sessionRow(row, item, dialog, active, marks) {
    const unread = marks.has(item.id)
    const kind = status(item, marks)
    const contents = [
      ui.text(item.title, {
        size: 13,
        truncate: true,
        grow: 1,
        minW: 0,
        weight: unread ? "semibold" : active ? "medium" : "regular",
        color: active || unread ? "text-strong" : "text-muted",
      }),
    ]
    if (item.pinned) contents.push(ui.icon("pin", { size: 12, color: "icon-base" }))
    if (kind) contents.push(mark(kind))
    return ui.frame(
      {
        direction: "row",
        key: "loom-" + row.key,
        w: "full",
        h: 28,
        pl: 39,
        pr: 7,
        align: "center",
        gap: 6,
        radius: 6,
        role: "button",
        label: item.title,
        help: item.title,
        focusable: true,
        selected: active,
        hover: "surface-hover",
        onPress: () => select(row, dialog),
        onContextMenu: item.draft ? undefined : (e) => void sessionMenu(e, item, unread, dialog),
      },
      contents,
    )
  }
  /** @param {boolean} dialog @param {number|"full"} h @param {UiNode} [options] @param {UiNode} [footer] */
  function render(dialog, h, options, footer) {
    changed.Version()
    const edit = dialog ? popup : search
    const filter = edit.Text().trim().toLowerCase()
    const pick = cursor.get(edit)
    if (!pick) throw new Error("Missing search cursor")
    const { rows, sessions } = filtered(filter)
    const unread = new Set(data.marks.Get().unread)
    const current = Sessions.Routed()
    if (pick.filter !== filter || pick.index >= sessions.length) pick.index = 0
    pick.filter = filter
    pick.count = sessions.length
    const selected = filter
      ? sessions[pick.index]
      : sessions.find((i) => {
          const item = rows[i].item
          return item?.draft ? item.active : current?.serverId === "local" && current.id === item?.id
        })
    const prefix = dialog ? "loom-popup-" : "loom-"
    const header = [
      ui.field({
        key: prefix + "filter",
        editor: edit,
        icon: "magnifying-glass",
        placeholder: "Search sessions",
        grow: 1,
        minW: 0,
        clearable: !!filter,
        keys: filter ? ["ArrowUp", "ArrowDown", "Escape"] : dialog ? [] : ["ArrowUp"],
        focusDown: filter ? undefined : prefix + "tree",
        onSubmit: () => select(rows[filter ? (selected ?? -1) : sessions[0]], dialog),
      }),
    ]
    if (options) header.push(options)
    const children = [ui.row({ gap: 5, w: "full", h: 34, align: "center" }, header)]
    if (!filter && !dialog) children.push(...strip(unread))
    if (data.error()) children.push(ui.text(data.error(), { size: 12, color: "status-warning", truncate: true }))
    if (rows.length)
      children.push(
        ui.frame({ key: prefix + "tree", role: "list", focusGroup: true, grow: 1, minH: 0, w: "full", clip: true }, [
          ui.virtualList({
            key: prefix + "rows",
            grow: 1,
            w: "full",
            minH: 0,
            count: rows.length,
            estimatedRowHeight: 30,
            version: JSON.stringify([data.generation(), filter, selected]),
            rowKey: (i) => prefix + rows[i].key,
            renderRow: (i) => {
              const { item } = rows[i]
              return item
                ? sessionRow(rows[i], item, dialog, selected === i, unread)
                : folderRow(rows[i], dialog, unread)
            },
            ...(selected !== undefined ? { scrollToIndex: selected } : {}),
          }),
        ]),
      )
    else
      children.push(
        ui.text(filter ? "No matching sessions" : "No local sessions", {
          size: 12,
          color: "text-weak",
          pad: 8,
          grow: 1,
        }),
      )
    if (footer) children.push(footer)
    return ui.col({ key: dialog ? "loom-popup" : "loom", w: "full", h, clip: true, pad: dialog ? 12 : 0 }, children)
  }
  return { render, open, move, search }
}

module.exports = { createTree }
