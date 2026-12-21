const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pickerKeys, sessionKeys } = require("./picker-keys")
const { historyProjects, fullMatches } = require("./history-projects")
const { choiceChip, emptyResults } = require("./picker-controls")
const { excerpt } = require("./history-preview")
const indexSetting = '"experimental": { "sqlite_fts": true }'

/** @typedef {import("../src/rpc/session-types").SessionTextResult} Match */
/** @param {Match} row */
const anchor = (row) => row.matches.find((m) => m.session && m.messageID)
/** @param {Match} row */
const latest = (row) => Math.max(...row.matches.map((m) => m.time || 0), 0) || row.updated

const authors = { user: "You", assistant: "Agent", compaction: "Summary", title: "Title" }

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree */
function createHistory(ctx, data, tree) {
  const matches = scrollFades(ctx, "surface-1")
  const scopes = scrollFades(ctx, "surface-1", 28, 40)
  const { Server, Sessions, Dialog, Tabs, Composer, Menu, Toast, I18n } = ctx.services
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
  let needsIndex = false
  let active = false
  let version = 0
  let previewVersion = 0
  let wider = ""
  let cursor = 0
  let expanded = ""
  let full = false
  /** @type {RpcResults["sessionTextRead"]|undefined} */
  let preview
  function places() {
    const here = Sessions.Routed()
    return historyProjects(data.projects(), here?.serverId === "local" ? here.directory : "")
  }
  /** @param {Project} [next] */
  function scope(next) {
    project = next
    search()
    editor.Focus()
  }
  function stop() {
    active = false
    version++
    previewVersion++
    timer?.cancel()
  }
  function reset() {
    stop()
    project = undefined
    editor.SetText("")
    rows = []
    preview = undefined
  }
  /** @param {number} token @param {string} query @param {number} here */
  async function countAll(token, query, here) {
    try {
      const result = await data.rpc("sessionTextSearch", { query, scope: "all" })
      if (token !== version || result.status !== "ok") return
      const count = fullMatches(result)
      if (count <= here) return
      wider = `Search all projects (${count}${result.limited ? "+" : ""} full ${count === 1 ? "match" : "matches"})`
      changed.Fire()
    } catch {
      // An optional count must not replace a successful project search.
    }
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
      if (project && result.status === "ok" && query.trim() && fullMatches(result) < 3)
        void countAll(token, query, fullMatches(result))
      if (newest) rows.sort((a, b) => Number(!!a.partial) - Number(!!b.partial) || latest(b) - latest(a))
      needsIndex = result.status === "unavailable"
      if (needsIndex)
        message =
          "History search uses OpenCode’s experimental full-text index. Add this setting to opencode.json(c) to enable it."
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
    previewVersion++
    wider = ""
    expanded = ""
    preview = undefined
    rows = []
    needsIndex = false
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
    if (!active || !rows.includes(row)) return
    stop()
    Dialog.Close()
    Tabs.Open({ sessionId: row.sessionID, server: "local" })
  }
  /** @param {Match} row */
  async function show(row) {
    if (!active || !rows.includes(row)) return
    const match = anchor(row)
    const token = ++previewVersion
    full = false
    expanded = expanded === row.sessionID ? "" : row.sessionID
    preview = undefined
    changed.Fire()
    if (!expanded || !match?.session || !match.messageID) return
    try {
      // Session IDs are server-wide. Use the location that ran the search;
      // the matched worktree may not have started its own plugin instance.
      const result = await data.rpc(
        "sessionTextRead",
        { sessionID: match.session, messageID: match.messageID },
        project?.canonical,
      )
      if (token === previewVersion) preview = result
    } catch {
      if (token === previewVersion) preview = { status: "error", messages: [] }
    } finally {
      if (token === previewVersion) changed.Fire()
    }
  }
  /** @param {Match} row @param {UiEvent} [event] */
  async function menu(row, event) {
    if (!active || !rows.includes(row)) return
    const token = version
    const here = Sessions.Routed()
    const match = anchor(row)
    const canReference = Composer.Active() && here?.id !== row.sessionID && (!here || here.serverId === "local")
    const { groups, pinned } = data.groups()
    const pin = pinned.find(({ item }) => item.id === row.sessionID)
    const group = pin?.group || groups.find((g) => g.path === row.directory)
    const item = pin?.item || group?.items.find((i) => i.id === row.sessionID)
    const session =
      item && group && !row.archived
        ? tree.sessionOptions(event, item, group, data.unread().has(item.id), true)
        : undefined
    const choice = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-picker-search", align: "end" }),
      items: [
        { id: "open", title: "Open" },
        ...(match ? [{ id: "preview", title: expanded === row.sessionID ? "Hide preview" : "Preview" }] : []),
        ...(canReference ? [{ id: "reference", title: "Reference in current session" }] : []),
        { kind: "separator" },
        ...(session?.items ?? [{ id: "archive", title: row.archived ? "Unarchive" : "Archive" }]),
      ],
    })
    if (token !== version || !Dialog.IsOpen("switcher")) return
    // Closing a pointer menu leaves no focused field. Keep the next
    // keyboard action on the same result when the picker stays open.
    editor.Focus()
    if (choice === "open") return open(row)
    if (choice === "preview") return void show(row)
    if (choice === "reference" && canReference && Composer.Active() && Sessions.Routed()?.id === here?.id) {
      stop()
      Dialog.Close()
      const prefix = match?.messageID ? `See message ${match.messageID} in earlier` : "See earlier"
      Composer.InsertText(`${prefix} session “${row.title}” (${match?.session || row.sessionID}). `)
      Composer.Focus()
    } else if (choice === "archive") {
      stop()
      Dialog.Close()
      await setArchived(row, !row.archived, true)
    } else if (choice) return session?.run(choice)
  }
  /** @param {Match} row @param {boolean} archived @param {boolean} offerUndo */
  async function setArchived(row, archived, offerUndo) {
    try {
      const response = await Server.RequestAsync(
        "PATCH",
        "/api/session/" + Server.EncodeUri(row.sessionID),
        { archived },
        { server: "local" },
      )
      if (!response.ok) throw new Error()
      data.index.refresh()
      if (offerUndo)
        Toast.Show({
          title: (archived ? "Archived " : "Unarchived ") + row.title,
          actions: [{ label: "Undo", run: () => void setArchived(row, !archived, false) }],
        })
    } catch {
      Toast.Error("Could not update session")
    }
  }
  editor.Changed.Connect(search)
  editor.KeyPressed.Connect((key) => {
    if (!active) return
    const selected = rows.at(cursor)
    if (key === "Escape" && expanded) {
      previewVersion++
      expanded = ""
      preview = undefined
      changed.Fire()
      return
    }
    if (key === "Escape") return editor.SetText("")
    if (key === "alt+p" || key === "alt+Shift+p") {
      const choices = [undefined, ...places()]
      const at = choices.findIndex((p) => p?.id === project?.id)
      return scope(choices[(Math.max(0, at) + (key === "alt+p" ? 1 : -1) + choices.length) % choices.length])
    }
    if (selected && (key === "Shift+Enter" || key === "mod+.")) return void menu(selected)
    if (selected && (key === "ArrowRight" || key === "ArrowLeft")) return void show(selected)
    if (key !== "ArrowUp" && key !== "ArrowDown") return
    if (rows.length) cursor = (cursor + (key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length
    changed.Fire()
  })
  function refresh() {
    if (!Dialog.IsOpen("switcher")) return stop()
    search()
  }
  for (const event of ["session.archived", "session.unarchived", "session.deleted"])
    Server.OnEvent(event, { server: "local" }).Connect(refresh)
  Server.Connected.Connect(refresh)
  /** @param {UiNode} toggle */
  function render(toggle) {
    const revision = changed.Version()
    editor.Version()
    return renderHistory({
      matches,
      scopes,
      copySetting: needsIndex
        ? () => {
            ctx.services.System.CopyText(indexSetting)
            Toast.Show({ title: "Setting copied" })
          }
        : undefined,
      toggle,
      sessionKeys: sessionKeys(ctx),
      revision,
      editor,
      rows,
      cursor,
      expanded,
      preview,
      full,
      toggleFull: () => {
        full = !full
        changed.Fire()
      },
      newest,
      wider,
      message,
      projects: places(),
      project,
      scope,
      open,
      menu,
      show,
      date: (time) => I18n.Date(time, "monthDayTime"),
      sort: () => {
        newest = !newest
        search()
        editor.Focus()
      },
    })
  }
  return { editor, start, stop, reset, render }
}

/** @param {{
 * matches:ReturnType<typeof scrollFades>, scopes:ReturnType<typeof scrollFades>,
 * toggle:UiNode, revision:number, editor:Editor, rows:Match[], cursor:number, expanded:string, sessionKeys:string[],
 * preview?:RpcResults["sessionTextRead"], full:boolean,toggleFull:()=>void,newest:boolean, wider:string,message:string,
 * projects:Project[],project?:Project,scope:(project?:Project)=>void,
 * open:(row:Match)=>void, menu:(row:Match,event?:UiEvent)=>Promise<void>,show:(row:Match)=>Promise<void>,
 * date:(ms:number)=>string,sort:()=>void,copySetting?:(()=>void)
 * }} view */
function renderHistory(view) {
  const {
    revision,
    editor,
    rows,
    cursor,
    expanded,
    preview,
    newest,
    wider,
    message,
    projects,
    project,
    scope,
    open,
    menu,
    show,
    date,
    sort,
  } = view
  /** @param {Match} row @param {number} i */
  function renderRow(row, i) {
    const title = row.title || "Untitled"
    const details = [
      row.directory.split(/[\\/]/).filter(Boolean).at(-1) || row.directory,
      row.archived ? "Archived" : "",
      row.fork ? "Fork" : "",
    ]
      .filter(Boolean)
      .join(" · ")
    const expandedHere = expanded === row.sessionID
    const body = [
      ui.row({ align: "center", w: "full", gap: 6 }, [
        ui.text(title, { size: 13, weight: "medium", truncate: true, grow: 1, minW: 0 }),
        ui.text(details, { size: 12, color: "text-muted", help: row.directory, truncate: true, maxW: 150 }),
        ...(anchor(row)
          ? [
              ui.box({ revealOnHover: !expandedHere }, [
                ui.iconButton({
                  label: expandedHere ? "Collapse" : "Preview",
                  icon: expandedHere ? "chevron-down" : "chevron-right",
                  key: "loom-preview-" + row.sessionID,
                  size: "small",
                  variant: "ghost-muted",
                  onPress: () => void show(row),
                }),
              ]),
            ]
          : []),
      ]),
    ]
    if (expandedHere) {
      const messages = []
      if (!preview || !preview.messages.length)
        messages.push(
          ui.text(!preview ? "Loading preview…" : preview.message || "No preview available.", { size: 12, wrap: true }),
        )
      let shortened = false
      for (const entry of preview?.messages || []) {
        const matched = entry.messageID === anchor(row)?.messageID
        const snippet = excerpt(entry.text, matched ? query : "", matched ? 540 : 160)
        if (snippet !== entry.text) shortened = true
        messages.push(
          ui.text(`${authors[entry.kind]}: ${view.full ? entry.text : snippet}`, {
            size: 12,
            lineHeight: 17.4,
            wrap: true,
            w: "full",
            color: matched ? "text-strong" : "text-muted",
          }),
        )
      }
      if (shortened)
        messages.push(
          ui.button({
            key: "loom-full-preview",
            text: view.full ? "Show excerpts" : "Show full messages",
            size: "small",
            variant: "ghost-muted",
            onPress: view.toggleFull,
          }),
        )
      body.push(
        ui.col({ key: "loom-history-preview-" + row.sessionID, w: "full", px: 10, py: 8, gap: 6 }, [
          ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 2, fill: "border-base" }, []),
          ...messages,
        ]),
      )
    }
    if (!expandedHere || !preview?.messages.length)
      for (const m of row.matches) {
        const label = [authors[m.kind], m.subagent ? "Subagent" : "", m.time ? date(m.time) : ""]
          .filter(Boolean)
          .join(" · ")
        body.push(
          ui.text(label + ": " + m.text, {
            size: 12,
            lineHeight: 16.8,
            wrap: true,
            maxLines: 2,
            w: "full",
            color: cursor === i ? "text-base" : "text-muted",
            hoverGroupColor: "text-base",
            help: m.text,
          }),
        )
      }
    return ui.col({ w: "full" }, [
      ...(row.partial && !rows[i - 1]?.partial ? [ui.text("Other matches", { weight: "medium", pad: 8 })] : []),
      ui.frame(
        {
          key: "loom-history-" + row.sessionID,
          w: "full",
          px: 8,
          py: 6,
          gap: 2,
          hoverGroup: true,
          hover: "surface-hover",
          radius: 8,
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
  const query = editor.Text()
  const selected = rows.at(cursor)
  const selection = editor.SelectionUtf16()
  const atEnd = selection.start === query.length && selection.stop === query.length
  const previewKeys =
    atEnd && selected && anchor(selected) ? [expanded === selected.sessionID ? "ArrowLeft" : "ArrowRight"] : []
  const chosen = project?.id
  const chips = [undefined, ...projects].map((p) =>
    choiceChip(
      "loom-scope-" + (p?.id || "all"),
      p?.name || p?.canonical.split(/[\\/]/).pop() || "All projects",
      p?.id === chosen,
      () => scope(p),
      { project: true, help: p?.canonical },
    ),
  )
  return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
    ui.row({ key: "loom-picker-search", w: "full", gap: 4, align: "center" }, [
      ui.field({
        editor,
        key: "loom-history-filter",
        minW: 0,
        grow: 1,
        clearable: !!query,
        placeholder: "Search history",
        keys: [
          ...pickerKeys,
          ...view.sessionKeys,
          "alt+Enter",
          "alt+p",
          "alt+Shift+p",
          "mod+.",
          "Shift+Enter",
          "ArrowUp",
          "ArrowDown",
          ...previewKeys,
          ...(query || expanded ? ["Escape"] : []),
        ],
        onSubmit: () => {
          if (rows[cursor]) open(rows[cursor])
        },
      }),
      view.toggle,
    ]),
    ui.row({ w: "full", align: "center", gap: 6 }, [
      view.scopes.frame(
        {
          key: "loom-history-projects",
          align: "center",
          grow: 1,
          minW: 0,
          gap: 4,
          h: 24,
          scrollX: true,
        },
        [...chips, ui.box({ grow: 1 }, [])],
      ),
      ui.row({ gap: 2 }, [
        choiceChip("loom-history-relevance", "Best match", !newest, () => {
          if (newest) sort()
        }),
        choiceChip("loom-history-sort", "Newest", newest, () => {
          if (!newest) sort()
        }),
      ]),
    ]),
    ...(wider
      ? [ui.button({ key: "loom-widen", text: wider, variant: "ghost", size: "small", onPress: () => scope() })]
      : []),
    ...(view.copySetting
      ? [
          emptyResults(view.matches, message, false, [
            ui.text(indexSetting, { mono: true, size: 12, wrap: true }),
            ui.button({
              key: "loom-history-copy-setting",
              text: "Copy setting",
              icon: "copy",
              size: "small",
              onPress: view.copySetting,
            }),
            ui.text("OpenCode builds the index in the background. Older sessions appear as it finishes.", {
              size: 12,
              color: "text-muted",
              wrap: true,
              w: "full",
              textAlign: "center",
            }),
          ]),
        ]
      : message
        ? [
            rows.length
              ? ui.text(message, { size: 13, pad: 8, color: "text-muted" })
              : emptyResults(view.matches, message),
          ]
        : []),
    ...(rows.length
      ? [
          view.matches.list({
            key: "loom-history",
            count: rows.length,
            w: "full",
            grow: 1,
            minH: 0,
            estimatedRowHeight: 90,
            version: JSON.stringify([revision, cursor, expanded]),
            scrollToIndex: cursor,
            rowKey: (i) => rows[i].sessionID,
            renderRow: (i) => renderRow(rows[i], i),
          }),
        ]
      : []),
  ])
}
module.exports = { createHistory }
