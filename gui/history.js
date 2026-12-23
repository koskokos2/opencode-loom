const { statusLine } = require("./panel-state")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pickerKeys, step, rowAt, sessionKeys } = require("./picker-keys")
const { historyProjects, fullMatches } = require("./history-projects")
const { choiceChip, emptyResults } = require("./picker-controls")
const { excerpt, plainText, markTerms } = require("./history-preview")
const { onLocalConnection } = require("./server-events")
const indexSetting = '"experimental": { "sqlite_fts": true }'

/** @typedef {import("../src/rpc/session-types").SessionTextResult} Match */
/** @param {Match} row */
const anchor = (row) => row.matches.find((m) => m.session && m.messageID)
/** @param {Match} row */
const latest = (row) => Math.max(...row.matches.map((m) => m.time || 0), 0) || row.updated

const authors = { user: "You", assistant: "Agent", compaction: "Summary", title: "Title" }

// Sessions with only some of the words stay after the others in either order.
/** @param {Match[]} found @param {boolean} newest */
function ordered(found, newest) {
  if (!newest) return found
  return [...found].sort((a, b) => Number(!!a.partial) - Number(!!b.partial) || latest(b) - latest(a))
}

/** @param {RpcResults["sessionTextSearch"]} result @param {string} query */
function summary(result, query) {
  if (result.status === "unavailable")
    return "History search uses OpenCode’s experimental full-text index. Add this setting to opencode.json(c) to enable it."
  if (result.status === "unsupported") return "History search is unavailable with this SQLite build."
  if (!query.trim()) return "Search prompts, replies and summaries."
  if (!result.results.length) return "No matches. Recently enabled indexes may still be building."
  return result.limited ? "Showing the top matches." : ""
}

/** @param {WindowContext} ctx @param {TreeData} data @param {Match} row @param {boolean} archived @param {boolean} offerUndo */
async function setArchived(ctx, data, row, archived, offerUndo) {
  const { Server, Toast } = ctx.services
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
        actions: [{ label: "Undo", run: () => void setArchived(ctx, data, row, !archived, false) }],
      })
  } catch {
    Toast.Error("Could not update session")
  }
}

/** The messages around a match, shown below its result. One result at a time has them.
 * @param {TreeData} data @param {()=>void} redraw */
function resultPreview(data, redraw) {
  let version = 0
  let expanded = ""
  let full = false
  /** @type {RpcResults["sessionTextRead"]|undefined} */
  let preview
  function stop() {
    version++
  }
  function collapse() {
    stop()
    expanded = ""
    preview = undefined
  }
  /** @param {Match} row @param {string} [directory] */
  async function toggle(row, directory) {
    const match = anchor(row)
    const token = ++version
    full = false
    expanded = expanded === row.sessionID ? "" : row.sessionID
    preview = undefined
    redraw()
    if (!expanded || !match?.session || !match.messageID) return
    try {
      // Session IDs are server-wide. Use the location that ran the search;
      // the matched worktree may not have started its own plugin instance.
      const result = await data.rpc(
        "sessionTextRead",
        { sessionID: match.session, messageID: match.messageID },
        directory,
      )
      if (token === version) preview = result
    } catch {
      if (token === version) preview = { status: "error", messages: [] }
    } finally {
      if (token === version) redraw()
    }
  }
  function toggleFull() {
    full = !full
    redraw()
  }
  return { stop, collapse, toggle, toggleFull, expanded: () => expanded, view: () => ({ expanded, preview, full }) }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree */
function createHistory(ctx, data, tree) {
  const matches = scrollFades(ctx, "surface-1")
  const scopes = scrollFades(ctx, "surface-1", 28, 40)
  const { Server, Sessions, Dialog, Tabs, Composer, Menu, Toast, I18n } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  /** Results in the server's order. @type {Match[]} */
  let found = []
  /** @type {Match[]} */
  let rows = []
  /** @type {Project|undefined} */
  let project
  /** The search `rows` answer, which stays behind the field while the next one loads.
   * @type {{query:string,project?:Project}|undefined} */
  let searched
  /** @type {TaskHandle|undefined} */
  let timer
  let newest = false
  let message = ""
  let needsIndex = false
  let failed = false
  let loading = false
  // Enter pressed before the results for the latest text opens the first of them.
  let queued = false
  let active = false
  let openings = 0
  let version = 0
  /** @type {Set<string>} */
  const deleted = new Set()
  let wider = ""
  let cursor = 0
  let chosen = ""
  // `chosen` is only the first row, kept in place through a refresh, rather than one the reader moved to.
  let held = false
  const preview = resultPreview(data, () => changed.Fire())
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
    active = queued = false
    version++
    preview.stop()
    timer?.cancel()
  }
  function drop() {
    found = rows = []
    searched = undefined
    needsIndex = queued = false
    wider = ""
    preview.collapse()
  }
  function arrange() {
    rows = ordered(found, newest)
    cursor = rows.findIndex((row) => row.sessionID === chosen)
    // Enter mustn't open another session when the one the reader moved to is gone.
    if (cursor >= 0 || (chosen && !held)) return
    cursor = 0
    chosen = ""
  }
  const settled = () => searched?.query === editor.Text() && searched.project?.id === project?.id
  function reset() {
    stop()
    project = undefined
    editor.SetText("")
    drop()
  }
  /** @param {number} token @param {string} query @param {number} here */
  async function countAll(token, query, here) {
    try {
      const result = await data.rpc("sessionTextSearch", { query, scope: "all" })
      if (token !== version || result.status !== "ok") return
      const count = fullMatches(result)
      wider =
        count > here
          ? `Search all projects (${count}${result.limited ? "+" : ""} full ${count === 1 ? "match" : "matches"})`
          : ""
      changed.Fire()
    } catch {
      // An optional count must not replace a successful project search.
    }
  }
  /** @param {number} token @param {string} query */
  async function load(token, query) {
    const scoped = project
    const result = await data
      .rpc("sessionTextSearch", { query, scope: scoped ? "project" : "all" }, scoped?.canonical)
      .catch(() => undefined)
    if (token !== version) return
    loading = false
    failed = !result || result.status === "error"
    if (!result || failed) {
      drop()
      message = result?.message || "Could not search history. Check the Loom server."
      changed.Fire()
      return
    }
    const expanded = preview.expanded()
    const before = rows.find((row) => row.sessionID === expanded)
    found = result.results
    searched = { query, project: scoped }
    arrange()
    const still = rows.find((row) => row.sessionID === expanded)
    if (expanded && (!before || !still || anchor(before)?.messageID !== anchor(still)?.messageID)) preview.collapse()
    if (scoped && result.status === "ok" && query.trim() && fullMatches(result) < 3)
      void countAll(token, query, fullMatches(result))
    else wider = ""
    needsIndex = result.status === "unavailable"
    message = summary(result, query)
    changed.Fire()
    const first = rowAt(rows, cursor)
    if (queued && first) open(first)
    queued = false
  }
  /** @param {boolean} [again] The same search, so the reader keeps their place. */
  function search(again = false) {
    if (!active) return
    timer?.cancel()
    const token = ++version
    const query = editor.Text()
    if (again) {
      if (settled() && !chosen) {
        chosen = rowAt(rows, cursor)?.sessionID || ""
        held = true
      }
    } else {
      wider = chosen = ""
      cursor = 0
      queued = false
      preview.collapse()
    }
    loading = Server.IsLive()
    failed = false
    if (!loading || !query.trim()) drop()
    if (!loading) message = "History requires a live OpenCode server."
    else if (!rows.length) {
      message = "Searching"
      needsIndex = false
    }
    changed.Fire()
    if (loading)
      timer = task.delay(query ? 0.18 : 0, () => {
        // Opening a queued result stops the search, which would cancel this task and what opening the tab starts.
        timer = undefined
        void load(token, query)
      })
  }
  function start() {
    active = true
    openings++
    preview.collapse()
    const same = searched?.query === editor.Text()
    if (!same) drop()
    search(same)
  }
  /** @param {Match} row */
  function open(row) {
    if (!active) return
    stop()
    Dialog.Close()
    Tabs.Open({ sessionId: row.sessionID, server: "local" })
  }
  function submit() {
    const row = rowAt(rows, cursor)
    if (row && (chosen || settled())) open(row)
    else queued = loading
  }
  /** @param {Match} row */
  const listed = (row) => active && rows.some((other) => other.sessionID === row.sessionID)
  /** @param {Match} row */
  async function show(row) {
    if (listed(row)) await preview.toggle(row, searched?.project?.canonical)
  }
  /** @param {Match} row @param {UiEvent} [event] */
  async function menu(row, event) {
    if (!listed(row)) return
    const opening = openings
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
        ...(match ? [{ id: "preview", title: preview.expanded() === row.sessionID ? "Hide preview" : "Preview" }] : []),
        ...(canReference ? [{ id: "reference", title: "Reference in current session" }] : []),
        { kind: "separator" },
        ...(session?.items ?? [{ id: "archive", title: row.archived ? "Unarchive" : "Archive" }]),
      ],
    })
    if (!active || opening !== openings || !Dialog.IsOpen("switcher")) return
    // Closing a pointer menu leaves no focused field. Keep the next
    // keyboard action on the same result when the picker stays open.
    editor.Focus()
    if (!choice) return
    if (deleted.has(row.sessionID)) return void Toast.Show({ title: "This session was deleted." })
    if (choice === "open") return open(row)
    if (choice === "preview") {
      if (!listed(row)) return void Toast.Show({ title: "This session is no longer in the results." })
      return void show(row)
    }
    if (choice === "reference") {
      if (!Composer.Active() || Sessions.Routed()?.id !== here?.id)
        return void Toast.Show({ title: "The current session changed, so nothing was referenced." })
      stop()
      Dialog.Close()
      const prefix = match?.messageID ? `See message ${match.messageID} in earlier` : "See earlier"
      Composer.InsertText(`${prefix} session “${row.title}” (${match?.session || row.sessionID}). `)
      Composer.Focus()
    } else if (choice === "archive") {
      stop()
      Dialog.Close()
      await setArchived(ctx, data, row, !row.archived, true)
    } else return session?.run(choice)
  }
  editor.Changed.Connect(() => search())
  editor.KeyPressed.Connect((key) => {
    if (!active) return
    const selected = rowAt(rows, cursor)
    if (key === "Escape" && preview.expanded()) {
      preview.collapse()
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
    if (!rows.length) return
    cursor = step(cursor, key, rows.length)
    chosen = rows[cursor].sessionID
    held = false
    queued = false
    changed.Fire()
  })
  function refresh() {
    if (!Dialog.IsOpen("switcher")) return stop()
    search(true)
  }
  Server.OnEvent("session.deleted", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (payload && typeof payload === "object" && "sessionID" in payload && typeof payload.sessionID === "string")
      deleted.add(payload.sessionID)
  })
  for (const event of ["session.archived", "session.unarchived", "session.deleted"])
    Server.OnEvent(event, { server: "local" }).Connect(refresh)
  onLocalConnection(ctx, refresh)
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
      retry: failed
        ? () => {
            search()
            editor.Focus()
          }
        : undefined,
      loading,
      matched: searched?.query || "",
      toggle,
      sessionKeys: sessionKeys(ctx),
      revision,
      editor,
      rows,
      cursor,
      ...preview.view(),
      toggleFull: preview.toggleFull,
      newest,
      wider,
      message,
      projects: places(),
      project,
      scope,
      open,
      submit,
      menu,
      show,
      date: (time) => I18n.Date(time, "monthDayTime"),
      sort: () => {
        newest = !newest
        arrange()
        changed.Fire()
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
 * matched:string,loading:boolean,retry?:()=>void,submit:()=>void,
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
  /** @param {Pick<Match["matches"][number],"kind"|"time"|"subagent">} match */
  const who = (match) =>
    [authors[match.kind], match.subagent ? "Subagent" : "", match.time ? date(match.time) : ""]
      .filter(Boolean)
      .join(" · ")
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
          statusLine(!preview ? "Loading preview" : preview.message || "No preview available.", {
            busy: !preview,
            px: 0,
            slot: 10,
            gap: 8,
            h: 24,
          }),
        )
      let shortened = false
      for (const entry of preview?.messages || []) {
        const matched = entry.messageID === anchor(row)?.messageID
        const text = plainText(entry.text)
        const snippet = excerpt(text, matched ? view.matched : "", matched ? 540 : 160)
        if (snippet !== text) shortened = true
        const label = who({ ...entry, subagent: anchor(row)?.subagent })
        messages.push(
          ui.rich([label + ": ", ...markTerms(view.full ? text : snippet, view.matched)], {
            size: 12,
            lineHeight: 17.4,
            wrap: true,
            w: "full",
            color: matched ? "text-base" : "text-muted",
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
        const text = plainText(m.text)
        body.push(
          ui.rich([who(m) + ": ", ...markTerms(text, view.matched)], {
            size: 12,
            lineHeight: 16.8,
            wrap: true,
            maxLines: 2,
            w: "full",
            color: cursor === i ? "text-base" : "text-muted",
            hoverGroupColor: "text-base",
            help: text,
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
  const selected = rowAt(rows, cursor)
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
        onSubmit: view.submit,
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
      ui.row({ gap: 2, align: "center" }, [
        ...(view.loading && rows.length ? [ui.loader({ size: 10 })] : []),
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
              : emptyResults(
                  view.matches,
                  message,
                  view.loading,
                  view.retry
                    ? [ui.button({ key: "loom-history-retry", text: "Retry", size: "small", onPress: view.retry })]
                    : [],
                ),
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
            scrollToIndex: cursor < 0 ? undefined : cursor,
            rowKey: (i) => rows[i].sessionID,
            renderRow: (i) => renderRow(rows[i], i),
          }),
        ]
      : []),
  ])
}
module.exports = { createHistory }
