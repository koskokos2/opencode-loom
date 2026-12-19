const ui = require("@opencode/ui")
const { rowSelector } = require("./model")
const { sessionActions } = require("./session-actions")
const { createStrip, status, mark, summary } = require("./activity")
const { searchHistory } = require("./search-history")
const { createFolders } = require("./folders")
const { installAliases } = require("./aliases")
const { pickerKeys } = require("./picker-keys")
const { folderDetails } = require("./folder-details")
const { installPreview } = require("./agent-preview")
const { installComparison } = require("./compare-edits")
const { installCheckpoints } = require("./checkpoints")
const { folderCommands } = require("./folder-commands")

/** @param {WindowContext} ctx @param {TreeData} data */
function createSearch(ctx, data) {
  const search = ctx.CreateEditor()
  const popup = ctx.CreateEditor()
  /** @type {Map<Editor,{index:number,count:number,filter:string,chosen?:string,alternate?:()=>void}>} */
  const cursor = new Map()
  const changed = ctx.CreateSignal()
  const history = searchHistory(ctx, search, data)
  for (const editor of [search, popup]) {
    cursor.set(editor, { index: 0, count: 0, filter: "" })
    editor.KeyPressed.Connect((key) => {
      if (editor === popup && editor.Text().trim()) return
      const state = cursor.get(editor)
      if (!state) return
      if (key === "Escape") return editor.SetText("")
      if (key === "Shift+Enter" || key === "mod+.") return state.alternate?.()
      if (editor === search) {
        if (key === "alt+ArrowUp" || key === "alt+ArrowDown") return history.recall(key === "alt+ArrowUp" ? 1 : -1)
      }
      if (key !== "ArrowUp" && key !== "ArrowDown") return
      if (editor === search && !editor.Text() && key === "ArrowUp") return history.recall()
      state.chosen = undefined
      if (state.count) state.index = (state.index + (key === "ArrowUp" ? -1 : 1) + state.count) % state.count
      changed.Fire()
    })
  }
  return { search, popup, history, cursor, changed }
}

/** @param {TreeData} data @param {ReturnType<typeof installPreview>} preview @param {ReturnType<typeof sessionActions>["menu"]} sessionMenu @param {(row:TreeRow,dialog:boolean,keep?:boolean)=>void} select */
function createSessionRow(data, preview, sessionMenu, select) {
  /** @param {TreeRow} row @param {Item} item @param {boolean} dialog @param {boolean} active @param {Set<string>} marks */
  return (row, item, dialog, active, marks) => {
    const unread = marks.has(item.id)
    const kind = status(item, marks)
    const contents = [
      ui.text(preview.titles.title(item), {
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
    if (kind) {
      const elapsed = kind === "running" ? data.agents.elapsed(item.id) : ""
      const indicator = [mark(kind), ...(elapsed ? [ui.text(elapsed, { size: 11, color: "text-muted" })] : [])]
      if (preview.enabled())
        contents.push(
          ui.row(
            {
              key: (dialog ? "loom-popup-agent-" : "loom-agent-") + item.id,
              align: "center",
              gap: 4,
              px: 2,
              h: 22,
              role: "button",
              focusable: true,
              label: "Agent activity: " + item.title,
              help: "Agent activity",
              radius: 4,
              hover: "surface-hover",
              onPress: () => preview.show(item.id),
            },
            indicator,
          ),
        )
      else contents.push(...indicator)
    } else if (!row.flat) {
      const last = preview.lastActive(item, dialog)
      if (last) contents.push(ui.text(last, { size: 11, color: "text-weak" }))
    }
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
        help: preview.help(item, marks),
        onHover: (e) => preview.titles.hover(item, !!e.entered),
        focusable: true,
        selected: active,
        hover: "surface-hover",
        onPress: (e) => select(row, dialog, e.shift),
        onContextMenu: item.draft ? undefined : (e) => void sessionMenu(e, item, row.group, unread, dialog),
      },
      contents,
    )
  }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./pr-reader").installReader>} reader @param {import("./review-checkout").Git} git */
function createTree(ctx, data, reader, git) {
  const { Tabs, Sessions, Dialog, Menu } = ctx.services
  const { search, popup, history, cursor, changed } = createSearch(ctx, data)
  const strip = createStrip(ctx, data, select, reader.open)
  const {
    expand,
    choose,
    header: groupHeader,
    handle,
    dropTarget,
    ungroupTarget,
    suggestion,
  } = createFolders(ctx, data)
  const aliases = installAliases(ctx)
  const preview = installPreview(ctx, data)
  const since = installCheckpoints(ctx, data, reader.open)
  const { menu: sessionMenu, move: moveSession } = sessionActions(ctx, data, expand, preview, since)
  const compare = installComparison(ctx, data, moveSession)
  const sessionRow = createSessionRow(data, preview, sessionMenu, select)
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
  const filtered = rowSelector(data, limits)
  /** @param {number} step */
  function move(step) {
    const current = Sessions.Routed()
    const { rows, sessions } = filtered(search.Text().trim().toLowerCase(), false, current?.id).list
    if (!sessions.length) return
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
  /** @param {Folder} group @param {boolean} dialog @param {UiEvent} [event] */
  async function folderMenu(group, dialog, event) {
    const closed = data.tree.Get().collapsed
    const collapsed = closed.includes(group.key) || closed.includes(group.path)
    const commands = folderCommands(ctx, git, group.path, data.git.get(group.path), event)
    const id = await Menu.OpenAsync({
      ...(event?.x !== undefined && event.y !== undefined
        ? { x: event.x, y: event.y }
        : { anchorKey: dialog ? "loom-popup-actions" : "loom-options" }),
      items: [
        { id: "new", title: "New session" },
        { id: "changes", title: "Changes" },
        { id: "review", title: "Review PR" },
        { id: "since", title: "Since I last looked" },
        ...commands.items,
        { kind: "separator" },
        { id: "toggle", title: collapsed ? "Expand folder" : "Collapse folder" },
        { id: "group", title: "Move to group" },
        { id: "hide", title: "Hide folder" },
        { id: "refresh", title: "Refresh Git status" },
      ],
    })
    if (id === "new") draft(group, dialog, true)
    if (id === "changes") void data.changes.working(group.path)
    if (id === "review") reader.review(group.path)
    if (id) commands.run(id)
    if (id === "since") since({ directory: group.path, id: "" })
    if (id === "toggle") expand(group)
    if (id === "group") void choose(group, event)
    if (id === "hide") data.prefs.hide(group.path)
    if (id === "refresh") void data.refresh()
  }
  /** @param {TreeRow} row @param {boolean} dialog @param {Set<string>} unread */
  function folderRow(row, dialog, unread) {
    const warning = data.agents.conflicts().find((c) => c.directory === row.group.path)
    const { group, open: expanded } = row
    const details = folderDetails(data, group.path, git, dialog, reader)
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
          onContextMenu: (e) => void folderMenu(group, dialog, e),
        },
        [
          ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-base" }),
          ui.col({ grow: 1, minW: 0, gap: 2 }, [
            ui.row({ align: "center", gap: 6, w: "full" }, [
              handle(group, dialog, !!expanded),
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
          ...(warning
            ? [
                ui.button({
                  key: (dialog ? "loom-popup-overlap-" : "loom-overlap-") + group.path,
                  text: "!",
                  size: "small",
                  variant: "neutral",
                  help: data.agents.title(warning),
                  onPress: () => compare(warning),
                }),
              ]
            : []),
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
  /** @param {boolean} dialog @param {number|"full"} h @param {UiNode} [options] @param {UiNode} [footer] */
  function render(dialog, h, options, footer) {
    changed.Version()
    const edit = dialog ? popup : search
    const filter = edit.Text().trim().toLowerCase()
    const pick = cursor.get(edit)
    if (!pick) throw new Error("Missing search cursor")
    const current = Sessions.Routed()
    const {
      list: { rows, sessions },
      unread,
    } = filtered(filter, dialog, current?.id)
    if (pick.filter === filter && filter && pick.chosen)
      pick.index = sessions.findIndex((i) => rows[i].key === pick.chosen)
    if (pick.filter !== filter || pick.index < 0 || pick.index >= sessions.length) pick.index = 0
    pick.filter = filter
    pick.count = sessions.length
    const selected = filter
      ? sessions[pick.index]
      : sessions.find((i) => {
          const item = rows[i].item
          return item?.draft ? item.active : current?.serverId === "local" && current.id === item?.id
        })
    const prefix = dialog ? "loom-popup-" : "loom-"
    pick.chosen = filter && selected !== undefined ? rows[selected].key : undefined
    const submit = (keep = false) => select(rows[filter ? (selected ?? -1) : sessions[0]], dialog, keep)
    const highlighted = selected === undefined ? undefined : rows[selected]
    function actions() {
      if (highlighted?.item && !highlighted.item.draft)
        void sessionMenu(undefined, highlighted.item, highlighted.group, unread.has(highlighted.item.id), true)
    }
    pick.alternate = dialog ? actions : () => submit(true)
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
          "Shift+Enter",
          "alt+Enter",
          ...(dialog ? [...pickerKeys, "mod+."] : ["alt+ArrowUp", "alt+ArrowDown"]),
          ...(filter ? ["ArrowUp", "ArrowDown", "Escape"] : dialog ? [] : ["ArrowUp"]),
        ],
        focusDown: filter ? undefined : prefix + "tree",
        onSubmit: (e) => submit(e.shift),
      }),
    ]
    if (dialog && highlighted?.item && !highlighted.item.draft)
      header.push(
        ui.button({
          key: "loom-popup-actions",
          text: "Session actions",
          size: "small",
          variant: "ghost-muted",
          help: `Shift+Enter · ${highlighted.item.title}`,
          onPress: actions,
        }),
      )
    if (options)
      header.push(
        data.prefs.filterButton(() => void history.recent()),
        options,
      )
    const children = [ui.row({ gap: 5, w: "full", h: 34, align: "center" }, header)]
    if (!filter && !dialog) children.push(...suggestion(), ...strip(unread))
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
            version: JSON.stringify([data.generation(), filter, selected, rows.length, preview.version(dialog)]),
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
                ? ungroupTarget(sessionRow(rows[i], item, dialog, selected === i, unread), dialog, item.id)
                : dropTarget(group, folderRow(rows[i], dialog, unread), dialog)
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
  return {
    render,
    move,
    search,
    popup,
    currentMenu,
    select,
    sessionMenu,
    folderMenu,
    draft,
    aliases,
    compare,
    since,
    openPr: reader.open,
    reloadPr: reader.afterWrite,
    git,
  }
}

module.exports = { createTree }
