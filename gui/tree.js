const ui = require("@opencode/ui")
const { visibleRows } = require("./model")
const { sessionActions } = require("./session-actions")
const { createStrip, status, mark, summary } = require("./activity")
const { searchHistory } = require("./preferences")
const { createFolders } = require("./folders")
const { installAliases } = require("./aliases")
const { pickerKeys } = require("./picker-keys")

/** @param {WindowContext} ctx @param {TreeData} data */
function createSearch(ctx, data) {
  const search = ctx.CreateEditor()
  const popup = ctx.CreateEditor()
  /** @type {Map<Editor,{index:number,count:number,filter:string}>} */
  const cursor = new Map()
  const changed = ctx.CreateSignal()
  const history = searchHistory(ctx, search, data)
  for (const editor of [search, popup]) {
    const state = { index: 0, count: 0, filter: "" }
    cursor.set(editor, state)
    editor.KeyPressed.Connect((key) => {
      if (key === "Escape") return editor.SetText("")
      if (key !== "ArrowUp" && key !== "ArrowDown") return
      if (editor === search && !editor.Text() && key === "ArrowUp") return history.recall()
      if (state.count) state.index = (state.index + (key === "ArrowUp" ? -1 : 1) + state.count) % state.count
      changed.Fire()
    })
  }
  return { search, popup, history, cursor, changed }
}

/** @param {WindowContext} ctx @param {TreeData} data */
function createTree(ctx, data) {
  const { Tabs, Sessions, Dialog, Menu } = ctx.services
  const { search, popup, history, cursor, changed } = createSearch(ctx, data)
  const strip = createStrip(ctx, data, select)
  const { expand, choose, header: groupHeader } = createFolders(ctx, data)
  const aliases = installAliases(ctx)
  const sessionMenu = sessionActions(ctx, data, expand)
  /** @type {Map<string,number>} */
  const limits = new Map()
  data.prefs.perFolder.Changed.Connect(() => limits.clear())
  function currentMenu() {
    const current = Sessions.Routed()
    if (current?.serverId !== "local") return
    const { groups, pinned } = data.groups()
    const pin = pinned.find((row) => row.item.id === current.id)
    const group = pin?.group || groups.find((g) => g.items.some((entry) => entry.id === current.id))
    const item = pin?.item || group?.items.find((entry) => entry.id === current.id)
    if (group && item) void sessionMenu(undefined, item, group, data.unread().has(item.id), false)
  }
  /** @param {TreeRow | undefined} row @param {boolean} dialog @param {boolean} [keep] */
  function select(row, dialog, keep = false) {
    if (!row?.item) return
    const { group, item } = row
    if (dialog) Dialog.Close()
    else history.opened(keep)
    expand(group, true)
    if (item.draft) Tabs.Focus(item.id)
    else {
      if (data.marks.Get().unread.includes(item.id))
        data.marks.Set({ unread: data.marks.Get().unread.filter((id) => id !== item.id) })
      Tabs.Open({ sessionId: item.id, server: "local" })
    }
  }
  /** @param {string} filter */
  const filtered = (filter, dialog = false) =>
    visibleRows(data.groups(), data.git, new Set(data.tree.Get().collapsed), filter, {
      ...data.prefs.options(),
      ...(dialog ? { ignore: { changes: false, ahead: false } } : data.prefs.sidebar()),
      current: Sessions.Routed()?.id,
      limits,
      unread: data.unread(),
    })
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
  /** @param {Folder} group @param {boolean} dialog @param {boolean} [ask] */
  function draft(group, dialog, ask) {
    expand(group, true)
    aliases.start(group, dialog, ask)
  }
  /** @param {TreeRow} row @param {boolean} dialog @param {Set<string>} unread */
  function folderRow(row, dialog, unread) {
    const { group, open: expanded } = row
    const state = data.git.get(group.path)
    const branch = data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))
    const details = []
    if (branch && state) {
      details.push(
        ui.icon("branch", { size: 13, color: "icon-base" }),
        ui.text(branch, { size: 12, color: "text-muted", grow: 1, truncate: true, minW: 0 }),
      )
    }
    if (state && data.prefs.counts.Get().shown) {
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
    return ui.col({ w: "full", pt: 7 }, [
      ui.frame(
        {
          direction: "row",
          align: "center",
          w: "full",
          h: details.length ? 44 : 28,
          radius: 6,
          hover: "surface-hover",
          key: (dialog ? "loom-popup-" : "loom-") + row.key,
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
                { id: "group", title: "Move to group" },
                { id: "hide", title: "Hide folder" },
                { id: "refresh", title: "Refresh Git status" },
              ],
            }).then((id) => {
              if (id === "new") draft(group, dialog, true)
              if (id === "toggle") expand(group)
              if (id === "group") void choose(group, dialog, e)
              if (id === "hide") data.prefs.hide(group.path)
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
                size: data.prefs.folderSize.Get().px,
                color: "text-strong",
                weight: "semibold",
                grow: 1,
                minW: 0,
                truncate: true,
              }),
            ]),
            ...(details.length ? [ui.row({ pl: 21, w: "full", align: "center", gap: 4 }, details)] : []),
          ]),
          ...(expanded ? [] : summary(group, unread)),
          ui.iconButton({
            key: (dialog ? "loom-popup-add-" : "loom-add-") + group.path,
            icon: "plus",
            label: "New session in " + group.name,
            size: "small",
            variant: "ghost-muted",
            onPress: (e) => draft(group, dialog, e.alt),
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
    if (row.flat) contents.push(ui.text(row.group.name, { size: 11, color: "text-weak", maxW: 86, truncate: true }))
    if (item.pinned) contents.push(ui.icon("loom-pin", { size: 12, color: "icon-base" }))
    if (kind) contents.push(mark(kind))
    return ui.frame(
      {
        direction: "row",
        key: (dialog ? "loom-popup-" : "loom-") + row.key,
        w: "full",
        h: 28,
        pl: row.flat ? 8 : 39,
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
        onPress: (e) => select(row, dialog, e.shift),
        onContextMenu: item.draft ? undefined : (e) => void sessionMenu(e, item, row.group, unread, dialog),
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
    const { rows, sessions } = filtered(filter, dialog)
    const unread = data.unread()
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
        keys: [
          ...(dialog ? pickerKeys : []),
          ...(filter ? ["ArrowUp", "ArrowDown", "Escape"] : dialog ? [] : ["ArrowUp"]),
        ],
        focusDown: filter ? undefined : prefix + "tree",
        onSubmit: (e) => select(rows[filter ? (selected ?? -1) : sessions[0]], dialog, e.shift),
      }),
    ]
    if (options) header.push(data.prefs.filterButton(), options)
    const children = [ui.row({ gap: 5, w: "full", h: 34, align: "center" }, header)]
    if (!filter && !dialog) children.push(...strip(unread))
    const only = !dialog && data.prefs.sidebar().only
    if (only)
      children.push(
        ui.button({
          key: "loom-clear-only",
          text: `Only ${only} · Clear`,
          size: "small",
          variant: "ghost-muted",
          onPress: () => data.prefs.narrow(""),
        }),
      )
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
            version: JSON.stringify([data.generation(), filter, selected, rows.length]),
            rowKey: (i) => prefix + rows[i].key,
            renderRow: (i) => {
              const { item, collection, more, group } = rows[i]
              if (collection) return groupHeader(rows[i], collection, dialog)
              if (more !== undefined)
                return ui.button({
                  text: more ? `Show more (${more})` : "Show fewer",
                  variant: "ghost-muted",
                  size: "small",
                  ml: 32,
                  onPress: () => {
                    const step = data.prefs.options().limit
                    if (more) limits.set(group.path, (limits.get(group.path) ?? step) + step)
                    else limits.delete(group.path)
                    data.invalidate()
                  },
                })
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
    return ui.col({ key: dialog ? "loom-popup" : "loom", w: "full", h, clip: true }, children)
  }
  return { render, move, search, popup, currentMenu, select, sessionMenu, draft, aliases }
}

module.exports = { createTree }
