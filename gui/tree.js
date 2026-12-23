const ui = require("@opencode/ui")
const { rowSelector } = require("./model")
const { family } = require("./session-family")
const { sessionActions } = require("./session-actions")
const { createStrip, status, mark, filterBar } = require("./activity")
const { searchHistory } = require("./search-history")
const { createFolders } = require("./folders")
const { tint } = require("./group-editor")
const { installAliases } = require("./aliases")
const { treeKeys } = require("./picker-keys")
const { sidebarHistoryButton } = require("./picker-controls")
const { createFolderRow } = require("./folder-row")
const { hoverMark } = require("./hover-mark")
const { spacing } = require("./row-layout")
const { hasDetails } = require("./folder-details")
const { installActivityTime } = require("./activity-time")
const { titleScroll } = require("./title-scroll")
const { installComparison } = require("./compare-edits")
const { folderCommands } = require("./folder-commands")
const { scrollFades } = require("./scroll-fades")
const { treeScroll } = require("./tree-scroll")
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
      if (state.count) state.index = Math.max(0, Math.min(state.count - 1, state.index + (key === "ArrowUp" ? -1 : 1)))
      changed.Fire()
    })
  }
  return { search, popup, history, cursor, changed }
}

/** @param {TreeData} data @param {ReturnType<typeof installActivityTime>} time @param {ReturnType<typeof titleScroll>} titles @param {ReturnType<typeof sessionActions>} actions @param {(row:TreeRow,dialog:boolean,keep?:boolean)=>void} select */
function createSessionRow(data, time, titles, actions, select) {
  /** @param {TreeRow} row @param {Item} item @param {boolean} dialog @param {boolean} active @param {Set<string>} marks */
  return (row, item, dialog, active, marks) => {
    const unread = marks.has(item.id)
    const kind = status(item, marks)
    const prefix = dialog ? "loom-popup-" : "loom-"
    const key = prefix + row.key
    const inset = row.flat || row.global
    const contents = [
      titles.label(key, item.title, {
        size: 13,
        mr: titles.margin(key),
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
            ...hoverMark.props,
            onPress: () => actions.pin(item, "unpin"),
          },
          [
            ...hoverMark.mark(2),
            ui.icon("opencode-worktree-sidebar:loom-pin", {
              size: inset ? 14 : 12,
              color: row.rail ? tint(row.rail) : inset ? "icon-base" : "icon-weak",
              hoverGroupColor: "icon-strong",
            }),
          ],
        ),
      )
    contents.push(
      ui.box(
        {
          key: prefix + (item.draft ? "close-draft-" : "archive-") + item.id,
          role: "button",
          label: (item.draft ? "Close draft: " : "Archive ") + item.title,
          help: item.draft ? "Close draft" : "Archive session",
          revealOnHover: true,
          ...hoverMark.props,
          w: 14,
          h: 14,
          center: true,
          focusable: true,
          onPress: item.draft ? () => actions.closeDraft(item.id) : () => void actions.archive(item, row.group, dialog),
        },
        [
          hoverMark.cover(!!titles.margin(key), dialog, active),
          ...hoverMark.mark(2),
          ui.icon(item.draft ? "close" : "archive", {
            size: 14,
            color: "icon-base",
            hoverGroupColor: "icon-strong",
          }),
        ],
      ),
    )
    if (inset) contents.push(ui.text(row.group.name, { size: 11, color: "text-weak", maxW: 86, truncate: true }))
    if (kind) {
      const elapsed = kind === "running" ? data.agents.elapsed(item.id) : ""
      if (elapsed) contents.push(ui.text(elapsed, { size: 11, tabular: true, color: "text-muted" }))
      contents.push(mark(kind))
    } else {
      const last = time.lastActive(item, dialog)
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
        help: titles.help(item.title),
        onHover: (e) => titles.reveal(key, !!e.entered, item.title, row.member),
        focusable: true,
        selected: active,
        hover: "surface-hover",
        onPress: (e) => select(row, dialog, e.shift),
        onContextMenu: item.draft ? undefined : (e) => void actions.menu(e, item, row.group, unread, dialog),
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
  const sidebarScroll = treeScroll(() => changed.Fire())
  const popupScroll = treeScroll(() => changed.Fire())
  ctx.Disposing.Connect(sidebarScroll.dispose)
  ctx.Disposing.Connect(popupScroll.dispose)
  const aliases = installAliases(ctx)
  const time = installActivityTime(ctx, data)
  const titles = titleScroll(ctx)
  const folders = createFolders(ctx, data, titles)
  const { expand, choose, membership, removeMember, suggestion } = folders
  const session = sessionActions(ctx, data, expand)
  const { menu: sessionMenu, move: moveSession } = session
  const strip = createStrip(ctx, data, select, reader, sessionMenu)
  const compare = installComparison(ctx, data, moveSession)
  const sessionRow = createSessionRow(data, time, titles, session, select)
  /** @type {Map<string,number>} */
  const limits = new Map()
  data.prefs.perFolder.Changed.Connect(() => limits.clear())
  /** @param {UiEvent} [event] */
  function currentMenu(event) {
    const current = Sessions.Routed()
    if (current?.serverId !== "local") return
    const found = data.find(current.id)
    if (found) void sessionMenu(event, found.item, found.group, data.unread().has(found.item.id), false)
  }
  // A folder found by a search opens in the tree, with the search out of its way.
  /** @param {Folder} group @param {boolean} keep */
  function openFolder(group, keep) {
    history.opened(true)
    expand(group, true)
    if (keep) return
    search.SetText("")
    sidebarScroll.reveal("dir-" + group.path)
  }
  /** @param {TreeRow | undefined} row @param {boolean} [dialog] @param {boolean} [keep] */
  function select(row, dialog = false, keep = false) {
    if (row?.open !== undefined && !row.collection && !dialog) return openFolder(row.group, keep)
    if (!row?.item) return
    const { item } = row
    if (dialog) Dialog.Close()
    else history.opened(keep)
    sidebarScroll.reveal("session-" + item.id)
    if (item.draft) Tabs.Focus(item.id)
    else {
      if (data.marks.Get().unread.includes(item.id))
        data.marks.Set({ unread: data.marks.Get().unread.filter((id) => id !== item.id) })
      Tabs.Open({ sessionId: item.id, server: "local" })
    }
  }
  const filtered = rowSelector(data, limits)
  /** The listed session on screen: a subagent's page belongs to the session above it. */
  function openRow() {
    const current = Sessions.Routed()
    return current?.serverId === "local" ? family(Sessions, current.id).at(-1) : undefined
  }
  /** @param {number} step */
  function move(step) {
    const open = openRow()
    const { rows, sessions } = filtered(search.Text().trim().toLowerCase(), false, open).list
    if (!sessions.length) return
    const index = sessions.findIndex((i) => {
      const item = rows[i].item
      return item?.draft ? item.active : item?.id === open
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
    const pr = data.prs.get(group.path)
    const member = membership(group.path)
    const commands = folderCommands(ctx, git, group.path, data.git.get(group.path), pr, event)
    const id = await Menu.OpenAsync({
      ...(event?.x !== undefined && event.y !== undefined
        ? { x: event.x, y: event.y }
        : { anchorKey: dialog ? "loom-picker-search" : "loom-filter-options", align: "end" }),
      items: [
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
    if (id === "group") void choose(group, event)
    if (id === "hide") data.prefs.hide(group.path)
  }
  const folderRow = createFolderRow(ctx, data, {
    git,
    reader,
    titles,
    folders,
    canAsk: aliases.canAsk,
    draft,
    compare,
    menu: folderMenu,
  })
  /** @param {boolean} dialog @param {number|"full"} h @param {UiNode} [options] @param {UiNode} [footer] @param {()=>void} [historySearch] */
  function render(dialog, h, options, footer, historySearch) {
    changed.Version()
    const edit = dialog ? popup : search
    const filter = edit.Text().trim().toLowerCase()
    const pick = cursor.get(edit)
    if (!pick) throw new Error("Missing search cursor")
    const open = openRow()
    const {
      list: { rows, sessions, targets },
      unread,
    } = filtered(filter, dialog, open)
    if (pick.filter === filter && filter && pick.chosen)
      pick.index = targets.findIndex((i) => rows[i].key === pick.chosen)
    // A search starts on its first session. The arrow keys also reach folders.
    if (pick.filter !== filter || pick.index < 0 || pick.index >= targets.length)
      pick.index = Math.max(0, targets.indexOf(sessions[0]))
    pick.filter = filter
    pick.count = targets.length
    const selected = filter
      ? targets[pick.index]
      : sessions.find((i) => {
          const item = rows[i].item
          return item?.draft ? item.active : !!open && open === item?.id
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
    const scroll = dialog ? popupScroll : sidebarScroll
    const active = open ?? Tabs.List().find((tab) => tab.kind === "draft" && tab.active && tab.server === "local")?.id
    const only = !dialog && data.prefs.sidebar().only
    scroll.update(
      rows.map((row) => row.key),
      {
        filter,
        narrowed: !!only,
        active: active && "session-" + active,
        match: pick.chosen,
        known: (key) => key.startsWith("session-") && !!data.find(key.slice(8)),
      },
    )
    const target = scroll.index()
    const children = [searchRow(ctx, dialog, edit, !!filter, submit, options, historySearch)]
    const width = sidebarWidth.get()
    if (!dialog) children.push(sidebarWidth.marker("loom-sidebar-width"))
    if (!dialog) children.push(...suggestion(), ...strip(unread, width))
    if (only) children.push(filterBar(only, sessions.length, () => data.prefs.narrow("")))
    const error = data.error()
    const loading = rows.length ? undefined : data.loading()
    if (error && loading !== "failed") children.push(treeWarning(error))
    if (rows.length)
      children.push(
        ui.frame({ key: prefix + "tree", role: "list", focusGroup: true, grow: 1, minH: 0, w: "full", clip: true }, [
          (dialog ? popupRows : sidebarRows).list({
            key: prefix + "rows",
            grow: 1,
            w: "full",
            minH: 0,
            count: rows.length,
            estimatedRowHeight: 30,
            version: JSON.stringify([
              data.generation(),
              filter,
              selected,
              target,
              rows.length,
              time.version(dialog),
              titles.version(),
              folders.drag.version(),
              active,
              width,
            ]),
            // Desktop puts this key on the row's outer node. It can pass to a
            // neighbour, so the row inside keeps its own.
            rowKey: (i) => prefix + "row-" + scroll.rowKey(i),
            onVisibleRows: scroll.onVisibleRows,
            onScroll: scroll.onScroll,
            renderRow: (i) => {
              const { item, collection, more, group } = rows[i]
              if (collection)
                return ui.col({ w: "full" }, [
                  ui.col({ w: "full", pt: spacing(rows, i) }, [folders.header(rows[i], collection, dialog)]),
                ])
              const content =
                more !== undefined
                  ? moreButton(rows[i], prefix, (extend) => {
                      const step = data.prefs.options().limit
                      if (extend) limits.set(group.path, (limits.get(group.path) ?? step) + step)
                      else {
                        limits.delete(group.path)
                        scroll.reveal("dir-" + group.path)
                      }
                      data.invalidate()
                    })
                  : item
                    ? sessionRow(rows[i], item, dialog, selected === i, unread)
                    : folderRow(rows, i, dialog, unread, !!filter && selected === i, active, scroll)
              return ui.col({ w: "full" }, [grouped(data, content, rows, i)])
            },
            ...(target !== undefined ? { scrollToIndex: target } : {}),
          }),
        ]),
      )
    else if (loading) children.push(waitingTree(loading, () => void data.refresh()))
    else {
      const { hideIdle, hideEmpty } = data.prefs.sidebar()
      const narrowed = !dialog && (hideIdle || hideEmpty) && data.groups().groups.length > 0
      children.push(emptyTree(filter, narrowed, historySearch))
    }
    if (footer) children.push(footer)
    return ui.col({ key: dialog ? "loom-popup" : "loom", w: "full", h, clip: true }, children)
  }
  return {
    render,
    /** The list left the sidebar, so its next appearance has to restore the place. */
    detach: sidebarScroll.detach,
    resetPopup: popupScroll.reset,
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
    groupReturned: folders.returned,
    compare,
    openPr: reader.open,
    git,
  }
}

/** @param {WindowContext} ctx @param {boolean} dialog @param {Editor} edit @param {boolean} filtered
 * @param {(keep?:boolean)=>void} submit @param {UiNode} [options] @param {()=>void} [historySearch] */
function searchRow(ctx, dialog, edit, filtered, submit, options, historySearch) {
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
  if (historySearch) header.push(sidebarHistoryButton(historySearch))
  if (options) header.push(options)
  return ui.row(
    {
      key: dialog ? "loom-picker-search" : "loom-sidebar-search",
      gap: dialog ? 4 : 6,
      pl: dialog ? 0 : 8,
      pr: dialog ? 0 : 3,
      mb: 8,
      w: "full",
      h: dialog ? 28 : 34,
      align: "center",
    },
    header,
  )
}
/** @param {"loading"|"failed"} state @param {()=>void} retry */
function waitingTree(state, retry) {
  const failed = state === "failed"
  return ui.col(
    { key: "loom-tree-" + state, w: "full", align: "center", grow: 1, minH: 0, pt: 24, gap: 10, clip: true },
    [
      ui.row({ gap: 8, align: "center" }, [
        ...(failed ? [] : [ui.loader({ size: 10 })]),
        ui.text(failed ? "Couldn't load sessions" : "Loading sessions", { size: 13, color: "text-muted" }),
      ]),
      ...(failed
        ? [ui.button({ key: "loom-tree-retry", text: "Retry", size: "small", variant: "ghost-muted", onPress: retry })]
        : []),
    ],
  )
}
/** @param {string} filter @param {boolean} narrowed @param {()=>void} [historySearch] */
function emptyTree(filter, narrowed, historySearch) {
  const message = filter ? "No sessions found" : narrowed ? "Nothing matches the filter" : "No sessions"
  return ui.col({ w: "full", align: "center", grow: 1, minH: 0, pt: 24, gap: 10, clip: true }, [
    ui.text(message, { size: 13, color: "text-muted" }),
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

/** @param {TreeRow} row @param {string} prefix @param {(extend:boolean)=>void} change */
function moreButton(row, prefix, change) {
  /** @param {boolean} extend */
  function button(extend) {
    const label = extend ? "Show more" : "Show less"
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
      : row.hiddenFailed
        ? [ui.icon("circle-exclamation", { key, size: 12, color: "status-danger", help: "Failed" })]
        : row.hiddenUnread
          ? [
              ui.box({ key, w: 12, h: 12, center: true, help: `${row.hiddenUnread} unread` }, [
                ui.box({ w: 5, h: 5, radius: 3, fill: "#4c6ef5" }, []),
              ]),
            ]
          : []),
    ...(row.canReduce ? [button(false)] : []),
  ])
}
// Virtual rows have separate clipping regions. Draw the rail in each one,
// with gaps around the folder and pin icons.
/** @param {TreeData} data @param {UiNode} content @param {TreeRow[]} rows @param {number} i */
function grouped(data, content, rows, i) {
  const { rail, item, open, group } = rows[i]
  if (rows[i].global && !rows.at(i + 1)?.global)
    return ui.col({ w: "full", gap: 9, pb: 10 }, [content, ui.box({ mx: 8, h: 1, fill: "border-weak" }, [])])
  if (!rail) return content
  const style = { w: 1.5, fill: tint(rail), opacity: 0.45 }
  const last = !rows.at(i + 1)?.rail
  const gap = open !== undefined ? spacing(rows, i) : 0
  const top = open !== undefined ? gap + 25 : item?.pinned ? 21 : 0
  // The last folder's rail ends beside its branch line. Without one there's no room below the icon.
  const beside = open !== undefined && hasDetails(data, group.path)
  const before = open !== undefined ? gap + 5 : item?.pinned ? 5 : 0
  return ui.box({ w: "full" }, [
    content,
    ...(before && i && rows[i - 1].rail ? [ui.box({ ...style, pin: { left: 14.25, top: 0 }, h: before }, [])] : []),
    ...(!last || !top || beside ? [ui.box({ ...style, pin: { left: 14.25, top, bottom: last ? 9 : 0 } }, [])] : []),
  ])
}
module.exports = { createTree }
