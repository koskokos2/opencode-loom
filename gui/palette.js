const { statusLine } = require("./panel-state")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pickerKeys, step, rowAt, sessionKeys } = require("./picker-keys")
const { paletteQuery } = require("./generated/palette-query")
const { results } = require("./palette-model")
const { onLocalConnection } = require("./server-events")

/** @typedef {ReturnType<typeof results>[number]} Result */
/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree
 * @param {ReturnType<typeof import("./prs").installPrs>} prs @param {()=>void} next
 * @param {(tab:string,query?:string)=>void} switchTab */
function createPalette(ctx, data, tree, prs, next, switchTab) {
  const matches = scrollFades(ctx, "surface-1")
  const { Dialog, Sessions, System, Server, Tabs, Menu, Toast } = ctx.services
  const editor = tree.popup
  const changed = ctx.CreateSignal()
  let active = false
  let revision = 0
  let openings = 0
  let cursor = 0
  let selection = ""
  let rendered = ""
  let checkedSprint = false
  /** @type {Result[]} */
  let rows = []
  /** @type {RpcResults["sessionTextSearch"]["results"]} */
  let history = []
  /** @type {TaskHandle|undefined} */
  let timer
  const visible = () => active && Dialog.IsOpen("switcher")
  function stop() {
    active = false
    revision++
    prs.picker.searchSprint(false)
    timer?.cancel()
    rows = []
    history = []
    selection = ""
    cursor = 0
    rendered = ""
  }
  /** @param {string} [picked] */
  function search(picked = "") {
    if (!active) return
    stop()
    active = true
    selection = picked
    changed.Fire()
    const token = revision
    const text = editor.Text()
    if (!text.trim() || !Server.IsLive()) return
    const query = paletteQuery(text)
    if (!query.sprint) return
    const current = () => visible() && revision === token && text === editor.Text()
    timer = task.delay(0.3, () => {
      // Every PR list shares the reads below, so typing on mustn't cancel them.
      timer = undefined
      if (!current()) return
      void prs.records.readLists()
      if (prs.records.enabled.Get().shown) {
        prs.picker.searchSprint(true)
        void prs.records.readSprint(false, false, !checkedSprint)
        checkedSprint = true
      }
      if (query.history.length < 2) return
      void data.rpc("sessionTextSearch", { query: query.history, scope: "all" }).then(
        (value) => {
          if (!current()) return
          history = value.results.filter((row) => row.matches.some((match) => match.kind !== "title"))
          changed.Fire()
        },
        () => {},
      )
    })
  }
  editor.Changed.Connect(() => search())
  // The same text, so the picked row stays picked.
  onLocalConnection(ctx, () => search(selection))
  function start() {
    checkedSprint = false
    active = true
    openings++
    search()
  }
  /** @param {Result} row */
  function valid(row) {
    return visible() && rendered === editor.Text() && rows.some((r) => r.key === row.key)
  }
  /** @param {Result} row @param {UiEvent} [event] */
  async function actions(row, event) {
    if (!valid(row)) return
    if (row.kind === "session" && row.item.draft) return
    if (row.kind === "session") return tree.sessionMenu(event, row.item, row.group, row.unread, true)
    if (row.kind === "folder") return tree.folderMenu(row.group, true, event)
    if (row.kind !== "link") return
    const opening = openings
    const links = row.linked || []
    const id = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-picker-search", align: "end" }),
      items: [
        ...links.map((pr, i) => ({ id: `linked-${i}`, title: `${pr.repo} #${pr.number}` })),
        {
          id: "open",
          title: row.review ? "Open on GitHub" : "Open in Linear",
        },
        ...(row.review ? [{ id: "reader", title: `Open PR #${row.review.pr.number}` }] : []),
        { id: "copy", title: row.review ? "Copy PR link" : "Copy ticket link" },
      ],
    })
    // The row can leave the results behind its menu, which changes nothing about a link.
    if (!visible() || opening !== openings) return
    const linked = links.find((_, i) => id === `linked-${i}`)
    if (linked) return System.OpenExternal(linked.url)
    if (id === "reader" && row.review) {
      stop()
      return run(row)
    }
    if (id === "copy") System.CopyText(row.url)
    if (id === "open") System.OpenExternal(row.url)
  }
  /** Why a Git command would be ignored. They say nothing themselves. @param {Result} row */
  function refusal(row) {
    if (row.kind !== "git" && row.kind !== "worktree-create") return
    const { path } = row.group
    if (row.kind === "worktree-create") {
      if (!Server.IsLive()) return "OpenCode's server is disconnected. Try again once it reconnects."
      if (!data.projects().some((project) => project.directories.includes(path)))
        return "OpenCode no longer lists this folder. Refresh and try again."
    } else if (tree.git.running.has(path)) return
    try {
      tree.git.reserve(path)()
    } catch (error) {
      return error instanceof Error ? error.message : "Another Git action is running in this folder."
    }
  }
  /** @param {Result} row */
  function open(row) {
    if (!valid(row)) return
    if (row.kind === "folder") return void actions(row)
    if (row.kind === "tab") return switchTab(row.tab, row.query)
    const problem = refusal(row)
    if (problem) return Toast.Error(problem)
    stop()
    const token = revision
    // Dialogs close after the press. One still open here means the command did nothing.
    task.defer(() => {
      if (revision !== token || !Dialog.IsOpen("switcher")) return
      active = true
      search()
      Toast.Error(`“${row.title}” didn't start. Wait for the current action to finish and try again.`)
    })
    run(row)
  }
  /** @param {Result} row */
  function run(row) {
    if (row.kind === "next") return next()
    if (row.kind === "maintenance") return tree.git.maintenance.open()
    if (row.kind === "watcher") return tree.git.watcher(row.group.path)
    if (row.kind === "worktree-create") return void tree.git.trees.run(row.kind, row.group.path)
    if (row.kind === "copy-branch") {
      Dialog.Close()
      System.CopyText(row.branch)
      return
    }
    if (row.kind === "git") return void tree.git.request(row.action, row.group.path)
    if (row.kind === "activity") return tree.git.backups.timeline(row.group.path)
    if (row.kind === "changes") return void data.changes.working(row.group.path)
    if (row.kind === "session") return tree.select(row, true)
    if (row.kind === "new") return tree.draft(row.group, true)
    Dialog.Close()
    if (row.kind === "refresh") void data.refresh()
    if (row.kind === "link") {
      if (row.review) tree.openPr(row.review.pr)
      else System.OpenExternal(row.url)
    }
    if (row.kind === "history") Tabs.Open({ sessionId: row.id, server: "local" })
  }
  editor.KeyPressed.Connect((key) => {
    if (!visible() || !editor.Text().trim()) return
    if (key === "Escape") return editor.SetText("")
    if (!rows.length) return
    if (key === "Shift+Enter" || key === "mod+.") {
      const row = rowAt(rows, cursor)
      return void (row && actions(row))
    }
    if (key !== "ArrowDown" && key !== "ArrowUp") return
    cursor = step(cursor, key, rows.length)
    selection = rows[cursor].key
    changed.Fire()
  })
  /** @param {UiNode} toggle */
  function render(toggle) {
    changed.Version()
    const { lists, sprint, version, listing, loading } = prs.records.snapshot()
    const text = editor.Text()
    const current = Sessions.Routed()?.directory
    const available = prs.records.enabled.Get().shown ? sprint : undefined
    const { hidden } = data.prefs.options()
    const found = history.filter((row) => !hidden.has(row.directory)).slice(0, 6)
    const items = results(text, data, lists, available, found, current, prs.reader.comments.label)
    rows = items
    rendered = text
    // A picked row that's gone leaves nothing highlighted, so Enter can't open the one that took its place.
    cursor = selection ? items.findIndex((row) => row.key === selection) : 0
    const selected = rowAt(items, cursor)
    const index = cursor
    const header = [
      ui.field({
        editor,
        key: "loom-popup-filter",
        grow: 1,
        minW: 0,
        placeholder: "Search everything · > commands",
        clearable: true,
        keys: [
          ...pickerKeys,
          ...sessionKeys(ctx),
          "ArrowUp",
          "ArrowDown",
          "Shift+Enter",
          "mod+.",
          "alt+Enter",
          "Escape",
        ],
        onSubmit: () => {
          if (selected) open(selected)
        },
      }),
    ]
    header.push(toggle)
    const body = [ui.row({ key: "loom-picker-search", gap: 4, mb: 8, w: "full", h: 28, align: "center" }, header)]
    if (items.length)
      body.push(
        matches.list({
          key: "loom-palette",
          grow: 1,
          minH: 0,
          w: "full",
          count: items.length,
          estimatedRowHeight: 48,
          version: JSON.stringify([data.generation(), version, text, index, current, changed.Version()]),
          scrollToIndex: index < 0 ? undefined : index,
          rowKey: (i) => "loom-popup-" + items[i].key,
          renderRow: (i) => {
            const row = items[i]
            const content = []
            if (row.heading)
              content.push(
                ui.text(row.heading, { size: 12, color: "text-muted", weight: "semibold", pl: 8, pt: 9, pb: 4 }),
              )
            content.push(
              ui.frame(
                {
                  key: "loom-popup-" + row.key,
                  role: "button",
                  label: row.title,
                  focusable: true,
                  selected: i === index,
                  hover: "surface-hover",
                  radius: 6,
                  px: 12,
                  py: 6,
                  w: "full",
                  gap: 2,
                  help: row.kind === "link" ? row.url : row.detail,
                  onPress: () => open(row),
                  onContextMenu: (e) => void actions(row, e),
                },
                [
                  ui.text(row.title, { size: 13, color: "text-strong", weight: "medium", truncate: true }),
                  ...(row.detail ? [ui.text(row.detail, { size: 12, color: "text-muted", truncate: true })] : []),
                ],
              ),
            )
            return ui.col({ w: "full" }, content)
          },
        }),
      )
    else {
      const waiting = (listing || loading) && paletteQuery(text).sprint
      body.push(
        statusLine(waiting ? "Searching" : "No matches. Try repo:, branch:, is:, has:, pr:, #, @ or >.", {
          busy: waiting,
          px: 12,
          slot: 10,
          gap: 8,
          h: 40,
        }),
      )
    }
    return ui.col({ key: "loom-popup", w: "full", h: "full", clip: true }, body)
  }
  return { start, stop, render }
}
module.exports = { createPalette }
