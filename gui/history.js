const ui = require("@opencode/ui")
const { pickerKeys } = require("./picker-keys")

/** @typedef {import("../src/rpc/session-types").SessionTextResult} Match */
/** @param {Match} row */
const anchor = (row) => row.matches.find((m) => m.session && m.messageID)
/** @param {Match} row */
const latest = (row) => Math.max(...row.matches.map((m) => m.time || 0), 0) || row.updated

/** @param {WindowContext} ctx @param {TreeData} data */
function createHistory(ctx, data) {
  const { Server, Sessions, Dialog, Tabs, Composer, Menu, Toast } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  /** @type {Match[]} */
  let rows = []
  /** @type {Project|undefined} */
  let project
  /** @type {TaskHandle|undefined} */
  let timer
  let newest = false
  let message = ""
  let active = false
  let version = 0
  let cursor = 0
  let expanded = ""
  /** @type {RpcResults["sessionTextRead"]|undefined} */
  let preview
  function stop() {
    active = false
    version++
    timer?.cancel()
  }
  function reset() {
    stop()
    project = undefined
    editor.SetText("")
    rows = []
    preview = undefined
  }
  /** @param {number} token @param {string} query */
  async function load(token, query) {
    try {
      const result = await data.rpc(
        "sessionTextSearch",
        { query, scope: project ? "project" : "all" },
        project?.canonical,
      )
      if (token !== version) return
      rows = result.results
      if (newest) rows.sort((a, b) => Number(!!a.partial) - Number(!!b.partial) || latest(b) - latest(a))
      if (result.status === "unavailable") message = "History search requires OpenCode’s experimental sqlite_fts index."
      else if (result.status === "unsupported") message = "History search is unavailable with this SQLite build."
      else if (result.status === "error") message = result.message || "Could not search history."
      else
        message = !query.trim()
          ? "Search prompts, replies and summaries."
          : !rows.length
            ? "No matches. Recently enabled indexes may still be building."
            : result.limited
              ? "Showing the top matches."
              : ""
    } catch {
      if (token === version) message = "Could not search history. Check the Loom server."
    } finally {
      if (token === version) changed.Fire()
    }
  }
  function search() {
    if (!active) return
    timer?.cancel()
    const token = ++version
    const query = editor.Text()
    expanded = ""
    preview = undefined
    rows = []
    cursor = 0
    message = Server.IsLive() ? "Searching…" : "History requires a live OpenCode server."
    changed.Fire()
    if (Server.IsLive()) timer = task.delay(query ? 0.18 : 0, () => void load(token, query))
  }
  function start() {
    active = true
    search()
  }
  /** @param {Match} row */
  function open(row) {
    stop()
    Dialog.Close()
    Tabs.Open({ sessionId: row.sessionID, server: "local" })
  }
  /** @param {Match} row */
  async function show(row) {
    const match = anchor(row)
    const token = ++version
    expanded = expanded === row.sessionID ? "" : row.sessionID
    preview = undefined
    changed.Fire()
    if (!expanded || !match?.session || !match.messageID) return
    try {
      const result = await data.rpc(
        "sessionTextRead",
        { sessionID: match.session, messageID: match.messageID },
        row.directory,
      )
      if (token === version) preview = result
    } catch {
      if (token === version) preview = { status: "error", messages: [] }
    } finally {
      if (token === version) changed.Fire()
    }
  }
  /** @param {Match} row @param {UiEvent} event */
  async function menu(row, event) {
    const token = version
    const here = Sessions.Routed()
    const match = anchor(row)
    const canReference = Composer.Active() && here?.id !== row.sessionID && (!here || here.serverId === "local")
    const choice = await Menu.OpenAsync({
      x: event.x,
      y: event.y,
      items: [
        { id: "open", title: "Open session" },
        ...(match ? [{ id: "preview", title: "Preview" }] : []),
        ...(canReference ? [{ id: "reference", title: "Reference in current session" }] : []),
        { id: "archive", title: row.archived ? "Unarchive" : "Archive" },
      ],
    })
    if (token !== version || !Dialog.IsOpen("switcher")) return
    if (choice === "open") open(row)
    if (choice === "preview") void show(row)
    if (choice === "reference" && canReference && Composer.Active() && Sessions.Routed()?.id === here?.id) {
      stop()
      Dialog.Close()
      const prefix = match?.messageID ? `See message ${match.messageID} in earlier` : "See earlier"
      Composer.InsertText(`${prefix} session “${row.title}” (${match?.session || row.sessionID}). `)
      Composer.Focus()
    }
    if (choice === "archive") {
      stop()
      Dialog.Close()
      const action = row.archived ? "Unarchive" : "Archive"
      if (!(await Dialog.ConfirmAsync({ title: action + " session?", body: row.title, confirmLabel: action }))) return
      try {
        const response = await Server.RequestAsync(
          "PATCH",
          "/api/session/" + Server.EncodeUri(row.sessionID),
          { archived: !row.archived },
          { server: "local" },
        )
        if (!response.ok) throw new Error()
        data.index.refresh()
      } catch {
        Toast.Error("Could not update session")
      }
    }
  }
  editor.Changed.Connect(search)
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") return editor.SetText("")
    if (key !== "ArrowUp" && key !== "ArrowDown") return
    if (rows.length) cursor = (cursor + (key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length
    changed.Fire()
  })
  for (const event of ["session.archived", "session.unarchived"])
    Server.OnEvent(event, { server: "local" }).Connect(search)
  Server.Connected.Connect(search)
  /** @param {Match} row @param {number} i */
  function renderRow(row, i) {
    const title = row.title || "Untitled"
    const details = [row.directory, row.archived ? "Archived" : "", row.fork ? "Fork" : ""].filter(Boolean).join(" · ")
    const expandedHere = expanded === row.sessionID
    const body = [
      ui.row({ align: "center", w: "full", gap: 5 }, [
        ui.text(title, { size: 14, weight: "semibold", truncate: true, grow: 1, minW: 0 }),
        ...(anchor(row)
          ? [
              ui.button({
                text: expandedHere ? "Collapse" : "Preview",
                size: "small",
                variant: "ghost-muted",
                onPress: () => void show(row),
              }),
            ]
          : []),
      ]),
      ui.text(details, { size: 12, truncate: true, color: "text-muted", help: details }),
    ]
    if (expandedHere) {
      if (!preview || !preview.messages.length)
        body.push(ui.text(!preview ? "Loading preview…" : preview.message || "No preview available.", { size: 13 }))
      for (const entry of preview?.messages || []) body.push(ui.text(`${entry.kind}: ${entry.text}`, { size: 13 }))
    } else
      for (const m of row.matches) {
        const label = [m.kind, m.subagent ? "Subagent" : "", m.time ? new Date(m.time).toLocaleString() : ""]
          .filter(Boolean)
          .join(" · ")
        body.push(ui.text(label + ": " + m.text, { size: 13, truncate: true, help: m.text }))
      }
    return ui.col({ w: "full" }, [
      ...(row.partial && !rows[i - 1]?.partial ? [ui.text("Other matches", { weight: "medium", pad: 8 })] : []),
      ui.frame(
        {
          key: "loom-history-" + row.sessionID,
          w: "full",
          pad: 8,
          gap: 4,
          hover: "surface-hover",
          radius: 6,
          selected: cursor === i,
          focusable: true,
          role: "button",
          label: title,
          onPress: () => open(row),
          onContextMenu: (e) => void menu(row, e),
        },
        body,
      ),
    ])
  }
  function render() {
    changed.Version()
    const projects = data.projects()
    const query = editor.Text()
    const matches = rows
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
      ui.field({
        editor,
        key: "loom-history-filter",
        w: "full",
        clearable: !!query,
        placeholder: "Search history",
        icon: "magnifying-glass",
        keys: [...pickerKeys, "ArrowUp", "ArrowDown", ...(query ? ["Escape"] : [])],
        onSubmit: () => {
          if (rows[cursor]) open(rows[cursor])
        },
      }),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.select({
          key: "loom-history-project",
          label: "History project",
          value: project?.id || "all",
          grow: 1,
          minW: 0,
          options: [
            { value: "all", label: "All projects" },
            ...projects.map((p) => ({ value: p.id, label: p.name || p.canonical })),
          ],
          onChange: ({ value }) => {
            project = projects.find((p) => p.id === value)
            search()
          },
        }),
        ui.button({
          text: newest ? "Newest" : "Relevance",
          variant: "ghost",
          size: "small",
          onPress: () => {
            newest = !newest
            search()
          },
        }),
      ]),
      ...(message ? [ui.text(message, { size: 13, pad: 8, color: "text-muted" })] : []),
      ...(matches.length
        ? [
            ui.virtualList({
              key: "loom-history",
              count: matches.length,
              w: "full",
              grow: 1,
              minH: 0,
              estimatedRowHeight: 90,
              version: JSON.stringify([version, cursor, !!preview]),
              scrollToIndex: cursor,
              rowKey: (i) => matches[i].sessionID,
              renderRow: (i) => renderRow(matches[i], i),
            }),
          ]
        : []),
    ])
  }
  return { editor, start, stop, reset, render }
}
module.exports = { createHistory }
