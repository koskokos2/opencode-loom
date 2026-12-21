const ui = require("@opencode/ui")
const { rowSelector } = require("./model")
const { sessionActions } = require("./session-actions")
const { createStrip, status, mark, summary, filterBar } = require("./activity")
const { searchHistory } = require("./search-history")
const { createFolders } = require("./folders")
const { tint } = require("./group-editor")
const { installAliases } = require("./aliases")
const { treeKeys } = require("./picker-keys")
const { folderDetails } = require("./folder-details")
const { installPreview } = require("./agent-preview")
const { installComparison } = require("./compare-edits")
const { installCheckpoints } = require("./checkpoints")
const { folderCommands } = require("./folder-commands")
const { scrollFades } = require("./scroll-fades")
const { measureWidth } = require("./viewport-size")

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

/** @param {TreeData} data @param {ReturnType<typeof installPreview>} preview @param {ReturnType<typeof sessionActions>} actions @param {(row:TreeRow,dialog:boolean,keep?:boolean)=>void} select */
function createSessionRow(data, preview, actions, select) {
  /** @param {TreeRow} row @param {Item} item @param {boolean} dialog @param {boolean} active @param {Set<string>} marks @param {(entered:boolean)=>void} hover */
  return (row, item, dialog, active, marks, hover) => {
    const unread = marks.has(item.id)
    const kind = status(item, marks)
    const prefix = dialog ? "loom-popup-" : "loom-"
    const key = prefix + row.key
    const help = preview.help(item, dialog)
    const inset = row.flat || row.global
    const contents = [
      preview.titles.label(key, item.title, {
        size: 13,
        mr: item.draft ? 0 : preview.titles.margin(key),
        weight: unread ? "semibold" : active ? "medium" : "regular",
        color: active || unread ? "text-strong" : "text-muted",
        hoverGroupColor: "text-strong",
      }),
    ]
    if (item.pinned)
      contents.unshift(
        ui.box(
          {
            key: prefix + "unpin-" + item.id,
            role: "button",
            label: "Unpin " + item.title,
            w: 14,
            h: 14,
            center: true,
            focusable: true,
            ...(inset ? {} : { pin: { left: 8, top: 6 } }),
            onPress: () => actions.pin(item, "unpin"),
          },
          [
            ui.icon("opencode-worktree-sidebar:loom-pin", {
              size: inset ? 14 : 12,
              color: row.rail ? tint(row.rail) : inset ? "icon-base" : "icon-weak",
              hoverGroupColor: "icon-base",
            }),
          ],
        ),
      )
    if (!item.draft)
      contents.push(
        ui.box(
          {
            key: prefix + "archive-" + item.id,
            role: "button",
            label: "Archive " + item.title,
            help: "Archive session",
            revealOnHover: true,
            fill: preview.titles.margin(key) ? (dialog ? "bg-base" : "bg-weak") : undefined,
            w: 14,
            h: 14,
            center: true,
            focusable: true,
            onPress: () => void actions.archive(item, row.group, dialog),
          },
          [ui.icon("archive", { size: 14, color: "icon-base" })],
        ),
      )
    if (kind) {
      const elapsed = kind === "running" ? data.agents.elapsed(item.id) : ""
      const indicator = [
        ...(elapsed ? [ui.text(elapsed, { size: 11, tabular: true, color: "text-muted" })] : []),
        mark(kind),
      ]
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
              help: help ? "Agent activity" : undefined,
              radius: 4,
              hover: "surface-hover",
              onPress: () => preview.show(item.id, dialog ? undefined : key),
            },
            indicator,
          ),
        )
      else contents.push(...indicator)
    } else if (inset) {
      contents.push(ui.text(row.group.name, { size: 11, color: "text-weak", maxW: 86, truncate: true }))
    } else {
      const last = preview.lastActive(item, dialog)
      if (last) contents.push(ui.text(last, { size: 11, color: "text-weak" }))
    }
    return ui.frame(
      {
        direction: "row",
        key,
        w: "full",
        h: 26,
        pl: inset ? 8 : 28,
        pr: 8,
        align: "center",
        gap: 6,
        radius: dialog ? 8 : 0,
        hoverGroup: true,
        role: "button",
        label: item.title,
        help,
        onHover: (e) => {
          preview.titles.reveal(key, !!e.entered, item.title)
          if (!dialog && !item.draft) hover(!!e.entered)
        },
        focusable: true,
        selected: active,
        hover: "surface-hover",
        onPress: (e) => select(row, dialog, e.shift),
        onContextMenu: item.draft
          ? undefined
          : (e) => {
              preview.hover.hide()
              void actions.menu(e, item, row.group, unread, dialog)
            },
      },
      contents,
    )
  }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./pr-reader").installReader>} reader @param {import("./review-checkout").Git} git */
function createTree(ctx, data, reader, git) {
  const sidebarRows = scrollFades(ctx, "bg-weak", 20, 32)
  const sidebarWidth = measureWidth(ctx, 226)
  const popupRows = scrollFades(ctx, "surface-1", 20, 32)
  const { Tabs, Sessions, Dialog, Menu } = ctx.services
  const { search, popup, history, cursor, changed } = createSearch(ctx, data)
  const {
    expand,
    choose,
    membership,
    removeMember,
    header: groupHeader,
    handle,
    dropTarget,
    ungroupTarget,
    suggestion,
  } = createFolders(ctx, data)
  const aliases = installAliases(ctx)
  const preview = installPreview(ctx, data)
  const since = installCheckpoints(ctx, data, reader.open)
  const session = sessionActions(ctx, data, expand, preview, since)
  const { menu: sessionMenu, move: moveSession } = session
  const strip = createStrip(ctx, data, select, reader, sessionMenu)
  const compare = installComparison(ctx, data, moveSession)
  const sessionRow = createSessionRow(data, preview, session, select)
  /** @type {Map<string,number>} */
  const limits = new Map()
  data.prefs.perFolder.Changed.Connect(() => limits.clear())
  /** @param {UiEvent} [event] */
  function currentMenu(event) {
    const current = Sessions.Routed()
    if (current?.serverId !== "local") return
    const { groups, pinned } = data.groups()
    const pin = pinned.find((row) => row.item.id === current.id)
    const group = pin?.group || groups.find((g) => g.items.some((entry) => entry.id === current.id))
    const item = pin?.item || group?.items.find((entry) => entry.id === current.id)
    if (group && item) void sessionMenu(event, item, group, data.unread().has(item.id), false)
  }
  /** @param {TreeRow | undefined} row @param {boolean} dialog @param {boolean} [keep] */
  function select(row, dialog, keep = false) {
    if (!row?.item) return
    preview.hover.hide()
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
  /** @param {Folder} group @param {boolean} dialog @param {UiEvent} [event] @param {boolean} [result] */
  async function folderMenu(group, dialog, event, result = false) {
    const pr = data.prs.get(group.path)
    const member = membership(group.path)
    const commands = folderCommands(ctx, git, group.path, data.git.get(group.path), pr, event)
    const id = await Menu.OpenAsync({
      ...(event?.x !== undefined && event.y !== undefined
        ? { x: event.x, y: event.y }
        : { anchorKey: dialog ? "loom-picker-search" : "loom-filter-options", align: "end" }),
      items: [
        ...(result ? [{ id: "since", title: "Since I last looked" }] : []),
        ...commands.items,
        member ? { id: "remove-group", title: "Remove from group" } : { id: "group", title: "Add to group" },
        { id: "hide", title: "Hide folder" },
        ...(git.trees.linked(group.path) ? [{ id: "worktree-remove", title: "Delete worktree" }] : []),
      ],
    })
    if (id === "changes") void data.changes.working(group.path)
    if (id === "review") reader.review(group.path)
    if (id === "remove-group" && member) removeMember(group.path, member.id)
    if (id) commands.run(id)
    if (id === "since") since({ directory: group.path, id: "" })
    if (id === "group") void choose(group, event)
    if (id === "hide") data.prefs.hide(group.path)
  }
  /** @param {TreeRow} row @param {boolean} dialog @param {Set<string>} unread @param {number} inset */
  function folderRow(row, dialog, unread, inset) {
    const warning = data.agents.conflicts().find((c) => c.directory === row.group.path)
    const { group, open: expanded } = row
    const details = folderDetails(data, group.path, git, dialog, reader)
    const key = (dialog ? "loom-popup-" : "loom-") + row.key
    const size = data.prefs.folderSize.Get().px
    const height = Math.max(30, Math.ceil(size * 1.25) + 10 + (details.length ? 17 : 0))
    if (!dialog) preview.hover.heights.set(row.key, height + inset)
    return ui.col({ w: "full", pt: inset }, [
      ui.frame(
        {
          direction: "row",
          align: "center",
          w: "full",
          h: height,
          radius: dialog ? 8 : 0,
          hoverGroup: true,
          hover: "surface-hover",
          key,
          onHover: (e) => preview.titles.reveal(key, !!e.entered),
          px: 8,
          gap: 6,
          role: "button",
          label: group.name,
          help: group.path,
          focusable: true,
          onPress: () => expand(group),
          onContextMenu: (e) => void folderMenu(group, dialog, e),
        },
        [
          ui.col({ grow: 1, minW: 0, gap: 2 }, [
            ui.row({ align: "center", gap: 6, w: "full" }, [
              handle(group, dialog, !!expanded),
              ui.text(group.name, {
                size,
                mr: warning ? 0 : preview.titles.margin(key),
                color: "text-strong",
                weight: "semibold",
                grow: 1,
                minW: 0,
                truncate: true,
              }),
              ...(warning
                ? [
                    ui.box(
                      {
                        key: (dialog ? "loom-popup-overlap-" : "loom-overlap-") + group.path,
                        label: data.agents.title(warning),
                        role: "button",
                        focusable: true,
                        w: 20,
                        h: 18,
                        center: true,
                        radius: 4,
                        hover: "surface-hover",
                        help: data.agents.title(warning),
                        onPress: () => compare(warning),
                      },
                      [ui.text("⚠︎", { size: 14, color: "status-warning" })],
                    ),
                  ]
                : []),
              addSession(group, dialog, !!preview.titles.margin(key), (e) => draft(group, dialog, e.alt)),
              ...(expanded ? [] : summary(group, unread)),
            ]),
            ...(details.length ? [ui.row({ pl: 20, w: "full", align: "center", gap: 4 }, details)] : []),
          ]),
        ],
      ),
    ])
  }
  /** @param {boolean} dialog @param {number|"full"} h @param {UiNode} [options] @param {UiNode} [footer] @param {()=>void} [historySearch] @param {number} [origin] */
  function render(dialog, h, options, footer, historySearch, origin = 0) {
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
    const children = [searchRow(ctx, dialog, edit, !!filter, submit, options)]
    const width = sidebarWidth.get()
    const docked = h === "full" && !dialog
    let inset = origin + 42
    if (!dialog) children.push(sidebarWidth.marker("loom-sidebar-width"))
    if (!filter && !dialog) {
      const suggestions = suggestion()
      const activity = strip(unread, width)
      inset += suggestions.length * 72 + activity.length * 26
      children.push(...suggestions, ...activity)
    }
    const only = !dialog && data.prefs.sidebar().only
    if (only) {
      inset += 30
      children.push(filterBar(only, sessions.length, () => data.prefs.narrow("")))
    }
    const error = data.error()
    if (error) children.push(treeWarning(error))
    if (rows.length)
      children.push(
        ui.frame({ key: prefix + "tree", role: "list", focusGroup: true, grow: 1, minH: 0, w: "full", clip: true }, [
          (dialog ? popupRows : sidebarRows).list({
            key: prefix + "rows",
            grow: 1,
            w: "full",
            minH: 0,
            count: rows.length,
            ...(!dialog ? { onVisibleRows: preview.hover.range, onScroll: preview.hover.scroll } : {}),
            estimatedRowHeight: 30,
            version: JSON.stringify([
              data.generation(),
              filter,
              selected,
              rows.length,
              preview.version(dialog),
              width,
              inset,
              docked,
            ]),
            rowKey: (i) => prefix + rows[i].key,
            renderRow: (i) => {
              const { item, collection, more, group } = rows[i]
              if (!dialog) rememberHeight(preview.hover.heights, rows, i, data)
              if (collection)
                return ui.col({ w: "full", pt: spacing(rows, i) }, [groupHeader(rows[i], collection, dialog)])
              const content =
                more !== undefined
                  ? moreButton(rows[i], prefix, (extend) => {
                      const step = data.prefs.options().limit
                      if (extend) limits.set(group.path, (limits.get(group.path) ?? step) + step)
                      else limits.delete(group.path)
                      data.invalidate()
                    })
                  : item
                    ? ungroupTarget(
                        sessionRow(
                          rows[i],
                          item,
                          dialog,
                          selected === i,
                          unread,
                          preview.hover.handler(rows, i, inset, width, docked),
                        ),
                        dialog,
                        item.id,
                      )
                    : dropTarget(group, folderRow(rows[i], dialog, unread, spacing(rows, i)), dialog)
              return grouped(content, rows, i)
            },
            ...(selected !== undefined ? { scrollToIndex: selected } : {}),
          }),
        ]),
      )
    else children.push(emptyTree(filter, historySearch))
    if (footer) children.push(footer)
    return ui.col({ key: dialog ? "loom-popup" : "loom", w: "full", h, clip: true }, children)
  }
  return {
    render,
    move,
    search,
    popup,
    currentMenu,
    recentSearches: () => void history.recent(),
    select,
    sessionMenu,
    sessionOptions: session.options,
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

/** @param {WindowContext} ctx @param {boolean} dialog @param {Editor} edit @param {boolean} filtered
 * @param {(keep?:boolean)=>void} submit @param {UiNode} [options] */
function searchRow(ctx, dialog, edit, filtered, submit, options) {
  const prefix = dialog ? "loom-popup-" : "loom-"
  const header = [
    ui.field({
      key: prefix + "filter",
      editor: edit,
      placeholder: dialog ? "Search everything · > commands" : "Search titles",
      grow: 1,
      minW: 0,
      clearable: filtered,
      keys: treeKeys(ctx, dialog, filtered),
      focusDown: filtered ? undefined : prefix + "tree",
      onSubmit: (e) => submit(e.shift),
    }),
  ]
  if (options) header.push(options)
  return ui.row(
    {
      key: dialog ? "loom-picker-search" : "loom-sidebar-search",
      gap: 4,
      pl: dialog ? 0 : 8,
      pr: dialog ? 0 : 2,
      mb: 8,
      w: "full",
      h: dialog ? 28 : 34,
      align: "center",
    },
    header,
  )
}
/** @param {Map<string,number>} heights @param {TreeRow[]} rows @param {number} i @param {TreeData} data */
function rememberHeight(heights, rows, i, data) {
  const row = rows[i]
  if (heights.size > 512) heights.clear()
  if (row.item) heights.set(row.key, row.global && !rows.at(i + 1)?.global ? 46 : 26)
  else if (row.collection)
    heights.set(row.key, spacing(rows, i) + (row.open ? 24 : Math.ceil(data.prefs.folderSize.Get().px * 1.25) + 26))
  else if (row.more !== undefined) heights.set(row.key, 25)
}
/** @param {string} filter @param {()=>void} [historySearch] */
function emptyTree(filter, historySearch) {
  return ui.col({ w: "full", align: "center", grow: 1, minH: 0, pt: 24, gap: 10, clip: true }, [
    ui.text(filter ? "No sessions found" : "No sessions", { size: 13, color: "text-muted" }),
    ...(filter && historySearch
      ? [
          ui.button({
            key: "loom-empty-history",
            text: "Search history",
            size: "small",
            variant: "neutral",
            onPress: historySearch,
          }),
        ]
      : []),
  ])
}

/** @param {string} message */
function treeWarning(message) {
  return ui.text(message, { size: 12, color: "status-warning", px: 8, py: 4, wrap: true, maxLines: 3, help: message })
}

/** @param {Folder} group @param {boolean} dialog @param {boolean} overlay @param {(e:UiEvent)=>void} onPress */
function addSession(group, dialog, overlay, onPress) {
  return ui.box(
    {
      key: (dialog ? "loom-popup-add-" : "loom-add-") + group.path,
      role: "button",
      focusable: true,
      w: 14,
      h: 14,
      center: true,
      revealOnHover: true,
      fill: overlay ? (dialog ? "bg-base" : "bg-weak") : undefined,
      label: "New session in " + group.name,
      help: "New session",
      onPress,
    },
    [ui.icon("plus", { size: 14, color: "icon-base" })],
  )
}
/** @param {TreeRow} row @param {string} prefix @param {(extend:boolean)=>void} change */
function moreButton(row, prefix, change) {
  /** @param {boolean} extend */
  function button(extend) {
    const label = extend ? `Show more (${row.more})` : "Show less"
    return ui.box(
      {
        key: prefix + (extend ? "extend-" : "reduce-") + row.group.path,
        role: "button",
        label,
        focusable: true,
        hoverGroup: true,
        hover: "surface-hover",
        px: 8,
        py: 2,
        radius: 6,
        onPress: () => change(extend),
      },
      [ui.text(label, { size: 11.5, color: "text-weak", hoverGroupColor: "text-strong" })],
    )
  }
  const key = prefix + "hidden-status-" + row.group.path
  return ui.row({ w: "full", align: "center", gap: 4, wrap: true, pl: 20, pt: 2, pb: 4 }, [
    ...(row.more ? [button(true)] : []),
    ...(row.hiddenWaiting
      ? [ui.icon("circle-exclamation", { key, size: 12, color: "status-warning", help: "Waiting for you" })]
      : row.hiddenUnread
        ? [ui.box({ key, w: 5, h: 5, radius: 3, fill: "#4c6ef5", help: `${row.hiddenUnread} unread` }, [])]
        : []),
    ...(row.canReduce ? [button(false)] : []),
  ])
}
/** @param {TreeRow[]} rows @param {number} i */
function spacing(rows, i) {
  return !i || (rows[i - 1].collection && rows[i - 1].open) || rows[i - 1].global
    ? 0
    : rows[i - 1].open === false
      ? 3
      : 10
}
// Virtual rows have separate clipping regions. Draw the rail in each one,
// with gaps around the folder and pin icons.
/** @param {UiNode} content @param {TreeRow[]} rows @param {number} i */
function grouped(content, rows, i) {
  const { rail, item, open } = rows[i]
  if (rows[i].global && !rows.at(i + 1)?.global)
    return ui.col({ w: "full", gap: 9, pb: 10 }, [content, ui.box({ mx: 8, h: 1, fill: "border-weak" }, [])])
  if (!rail) return content
  const style = { w: 1.5, fill: tint(rail), opacity: 0.45 }
  const last = !rows.at(i + 1)?.rail
  const gap = open !== undefined ? spacing(rows, i) : 0
  const top = open !== undefined ? gap + 25 : item?.pinned ? 21 : 0
  const before = open !== undefined ? gap + 5 : item?.pinned ? 5 : 0
  return ui.box({ w: "full" }, [
    content,
    ...(before && i && rows[i - 1].rail ? [ui.box({ ...style, pin: { left: 14.25, top: 0 }, h: before }, [])] : []),
    ...(!last || !top ? [ui.box({ ...style, pin: { left: 14.25, top, bottom: last ? 9 : 0 } }, [])] : []),
  ])
}
module.exports = { createTree }
