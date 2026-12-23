const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { panelViews } = require("./pr-views")
const { prKey } = require("./generated/pr-queue")
const { relativeTime } = require("./generated/agent-activity")
const { prMark } = require("./pr-mark")
const { onLocalConnection } = require("./server-events")
const { copyLogin } = require("./picker-controls")
const { panelState, statusLine } = require("./panel-state")
const { valid, queue, matchingQueue, pasted, organize, lane, sorts, facts } = require("./pr-dashboard-model")
/** @typedef {import("./pr-dashboard-model").Ref} Ref */
/** @typedef {import("./pr-views").QueueView} QueueView */
/** @typedef {ReturnType<typeof import("./pr-data").createPrData>} Records */
/** @typedef {ReturnType<typeof import("./pr-reader").installReader>} Reader */
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels
 * @param {Records} records @param {Reader} reader */
function dashboardState(ctx, data, panels, records, reader) {
  const { Sessions, Layout, Menu } = ctx.services
  const changed = ctx.CreateSignal()
  const views = panelViews(ctx)
  const editor = ctx.CreateEditor()
  /** @type {QueueView} */
  let current = { key: "", query: "", sources: [], sort: "priority", top: 0, collapsed: [] }
  let choosing = 0
  let disposed = false
  let focused = true
  /** @type {TaskHandle|undefined} */
  let poll
  const here = () =>
    !!current.key && current.key === Sessions.Routed()?.id && Layout.PanelState("prs", current.key) === "visible"
  function sources() {
    const selected = current.sources.filter((id) => id !== "sprint" || records.enabled.Get().shown)
    return selected.length || !current.sources.length ? selected : ["mine"]
  }
  const watching = () => here() && sources().includes("sprint")
  let revision = 0
  const listKey = () => `loom-pr-list:${current.key}:${revision}`
  /** @param {Partial<QueueView>} patch */
  function update(patch) {
    if (!here()) return
    if (patch.top === 0) {
      patch.anchor = undefined
      revision++
    }
    current = { ...current, ...patch }
    views.save(current, patch)
    changed.Fire()
  }
  function loadLists(force = false, recheck = false, opening = false) {
    const active = sources()
    const asked = force || opening
    if (active.includes("sprint")) void records.readSprint(force, false, recheck, asked)
    if (active.includes("mine") || active.includes("requested")) void records.readLists(force, asked)
    if (force && active.includes("activity")) data.refreshBranches()
  }
  function load(force = false, recheck = false, opening = true) {
    if (!here()) return
    loadLists(force, recheck, opening)
    if (current.selected) void reader.load(current.selected, force)
  }
  function schedule() {
    if (disposed || poll || !focused || !here()) return
    poll = task.delay(30, () => {
      poll = undefined
      if (!here()) return
      loadLists()
      if (current.selected) reader.poll(current.selected)
      schedule()
    })
  }
  /** @param {string} key @param {QueueView|undefined} view */
  function restore(key, view) {
    current = {
      key,
      query: view?.query || "",
      sources: view?.sources || [],
      sort: view?.sort || "priority",
      collapsed: view?.collapsed || [],
      width: Number.isFinite(view?.width) ? view?.width : undefined,
      selected: valid(view?.selected) ? view.selected : undefined,
      top: Math.max(0, view?.top || 0),
      anchor: typeof view?.anchor === "string" ? view.anchor : undefined,
    }
    editor.SetText(current.query)
    revision++
    changed.Fire()
  }
  async function focus(opening = true) {
    const session = Sessions.Routed()?.id
    if (!session || disposed) return
    if (current.key !== session) restore(session, views.get(session))
    if (!current.sources.length) {
      const token = ++choosing
      const available =
        records.enabled.Get().shown &&
        (await data.rpc("linearAvailable", {}).then(
          (r) => r.available,
          () => false,
        ))
      if (token !== choosing || current.key !== session || !here()) return
      current.sources = [available && records.enabled.Get().shown ? "sprint" : "mine"]
      changed.Fire()
    }
    load(false, true, opening)
    schedule()
  }
  /** @param {string} source @param {string} query */
  function carry(source, query) {
    const session = Sessions.Routed()?.id
    if (!session) return
    choosing++
    const view = views.get(session)
    restore(session, {
      sort: "priority",
      collapsed: [],
      ...view,
      key: session,
      sources: [source],
      query,
      top: 0,
      anchor: undefined,
      selected: undefined,
    })
    views.save(current, { query, sources: current.sources, top: 0, anchor: undefined, selected: undefined })
    load(false, true)
  }
  records.enabled.Changed.Connect(() => load())
  ctx.FocusChanged.Connect((value) => {
    focused = value
    if (!value) {
      poll?.cancel()
      poll = undefined
    } else if (here()) {
      loadLists(false, true)
      if (current.selected) reader.revisit(current.selected)
      schedule()
    }
  })
  onLocalConnection(ctx, (connected) => {
    choosing++
    if (connected && Layout.PanelState("prs") === "visible") void focus(false)
  })
  ctx.Disposing.Connect(() => {
    choosing++
    disposed = true
    poll?.cancel()
  })
  editor.Changed.Connect(() => {
    const query = editor.Text()
    if (query !== current.query) update({ query, top: 0 })
  })
  /** @param {Ref} ref */
  function preview(ref) {
    if (!here() || !valid(ref)) return
    const selected = { repo: ref.repo, number: ref.number }
    update({ selected })
    void reader.load(selected)
  }
  function back() {
    reader.leavePreview()
    update({ selected: undefined })
    task.defer(() => {
      if (here()) Layout.Focus("loom-pr-search")
    })
  }
  editor.KeyPressed.Connect((key) => {
    if (key === "Enter") {
      const ref = pasted(editor.Text())
      if (ref) preview(ref)
    } else panels.toggle()
  })
  async function sort() {
    const session = current.key
    const choice = await Menu.OpenAsync({
      anchorKey: "loom-pr-sort",
      items: Object.entries(sorts).map(([id, title]) => ({ id, title, checked: current.sort === id })),
    })
    if (session === current.key && choice && Object.hasOwn(sorts, choice)) update({ sort: choice, top: 0 })
  }
  /** @param {QueueItem} row @param {UiEvent} event */
  async function menu(row, event) {
    const session = current.key
    await reader.markMenu(row.pr, event, row.tickets, () => session === current.key && here())
  }
  /** @param {string} id */
  function toggle(id) {
    choosing++
    const active = sources()
    if (active.length === 1 && active[0] === id) return
    const next = active.includes(id) ? active.filter((s) => s !== id) : [...active, id]
    update({ sources: next, top: 0 })
    load(false, id === "sprint")
    schedule()
  }
  // A list that is still loading has its own key and starts at the top. Desktop keeps its first visible row in place
  // while rows arrive above, which moves its position, so only another first row means the person scrolled.
  let early = { key: "", first: "", y: 0, moved: false, anchor: "" }
  /** Whether the person scrolled the loading list.
   * @param {string} key @param {UiEvent} e @param {{key:string}[]} entries @param {string} [anchor] */
  function scrolledEarly(key, e, entries, anchor) {
    if (early.key !== key) early = { key, first: "", y: 0, moved: false, anchor: "" }
    const first = (e.first !== undefined && entries.at(e.first)?.key) || early.first
    if (first !== early.first && entries.some((entry) => entry.key === early.first)) early.moved = true
    early = { ...early, first, y: e.y ?? early.y, anchor: anchor ?? early.anchor }
    return early.moved
  }
  /** @param {string} key @param {UiEvent} e @param {{key:string}[]} entries @param {string} [anchor] */
  function scroll(key, e, entries, anchor) {
    if (!here()) return
    if (key === listKey() + ":loading") {
      if (!scrolledEarly(key, e, entries, anchor)) return
      current.top = Math.max(0, early.y)
      current.anchor = early.anchor || current.anchor
    } else if (key !== listKey()) return
    else if (anchor) {
      if (anchor === current.anchor) return
      current.anchor = anchor
      if (!current.top) return
    } else if (e.y !== undefined && e.y !== current.top) current.top = Math.max(0, e.y)
    else return
    views.save(current, { top: current.top, anchor: current.anchor })
  }
  return {
    changed,
    editor,
    sources,
    load,
    focus,
    update,
    back,
    preview,
    sort,
    menu,
    toggle,
    scroll,
    listKey,
    get: () => current,
    carry,
    watching,
  }
}

/** Why a chosen source has no list. @param {PullRequests|undefined} lists @param {Sprint|undefined} sprint */
function sourceProblem(lists, sprint) {
  if (sprint?.status === "needs-auth") return "Sign in to Linear to see Sprint."
  if (sprint?.status === "unavailable") return "Linear tools unavailable. Check your MCP connection."
  const either = [lists?.status, sprint?.status]
  if (either.includes("missing")) return "Install the GitHub CLI to list pull requests."
  if (either.includes("logged-out")) return "Sign in to the GitHub CLI to list pull requests."
  return lists?.status === "error" ? lists.message || "Could not list pull requests" : ""
}
/** @param {number} statuses @param {Sprint["progress"]} progress */
function progressText(statuses, progress) {
  if (statuses) return `Checking reviews and builds for ${statuses} PRs`
  if (progress?.step === "links") return `Checking links: ${progress.done} of ${progress.total}`
  return "Loading pull requests"
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels
 * @param {Records} records @param {()=>void} account @param {Reader} reader */
function installDashboard(ctx, data, panels, records, account, reader) {
  const queueList = scrollFades(ctx)
  const { System, Dialog } = ctx.services
  let mounted = ""
  let target = 0
  const {
    changed,
    editor,
    sources,
    load,
    focus,
    update,
    back,
    preview,
    sort,
    menu,
    toggle,
    scroll,
    listKey,
    get,
    carry,
    watching,
  } = dashboardState(ctx, data, panels, records, reader)
  /** @param {import("./pr-dashboard-model").Entry} entry */
  function card(entry) {
    const current = get()
    if (entry.kind === "heading") {
      const closed = current.collapsed.includes(entry.key)
      return ui.frame(
        {
          key: "loom-pr-group-" + entry.key,
          role: "button",
          label: entry.title,
          focusable: true,
          w: "full",
          px: 6,
          py: 5,
          hover: "surface-hover",
          radius: 5,
          onPress: () =>
            update({
              collapsed: closed ? current.collapsed.filter((k) => k !== entry.key) : [...current.collapsed, entry.key],
              top: 0,
            }),
        },
        [
          ui.row({ w: "full", align: "center", gap: 5 }, [
            ui.icon(closed ? "chevron-right" : "chevron-down", { size: 13, color: "icon-weak" }),
            ui.text(`${entry.title} · ${entry.count}`, { size: 12, weight: "semibold", color: "text-muted" }),
          ]),
        ],
      )
    }
    const { row, ticket } = entry
    const { pr } = row
    const selected = !!current.selected && prKey(current.selected) === row.key
    const unread = reader.comments.label(pr)
    const status = lane(row, unread)
    const details = facts(pr, row.sources.has("requested"), unread)
    return ui.col({ w: "full", gap: 3 }, [
      ...(ticket
        ? [
            ui.row({ w: "full", gap: 4, align: "center" }, [
              ui.text(`${ticket.id} · ${ticket.title}`, {
                size: 12,
                weight: "semibold",
                truncate: true,
                grow: 1,
                minW: 0,
                px: 8,
                pt: 6,
                help: ticket.title,
              }),
              ticketButton(ctx, panels.exit, current.key, ticket, row.key),
            ]),
          ]
        : []),
      ui.frame(
        {
          key: "loom-pr-" + row.key,
          label: pr.title,
          role: "button",
          focusable: true,
          w: "full",
          pad: 10,
          gap: 5,
          radius: 9,
          border: "border-weak",
          fill: selected ? "surface-selected" : "surface-1",
          hover: "surface-hover",
          onPress: () => preview(pr),
          onContextMenu: (e) => void menu(row, e),
        },
        [
          ui.row({ w: "full", gap: 5, align: "center" }, [
            prMark(pr, unread),
            ui.text(`${pr.repo} #${pr.number}`, { size: 12, truncate: true, grow: 1, minW: 0, color: "text-muted" }),
            ...(row.directory ? [ui.icon("folder", { size: 13, color: "icon-weak", help: row.directory })] : []),
            ...(row.updated
              ? [ui.text(relativeTime(row.updated, System.Now()), { size: 11, color: "text-faint" })]
              : []),
          ]),
          ui.text(pr.title, { size: 14, weight: "medium", color: "text-strong", truncate: true, help: pr.title }),
          ui.text(
            [row.author ? "@" + row.author : row.sources.has("mine") ? "Mine" : "", pr.branch]
              .filter(Boolean)
              .join(" · "),
            { size: 12, truncate: true, color: "text-muted" },
          ),
          ...(details.length
            ? [
                ui.text(details.join(" · "), {
                  size: 12,
                  truncate: true,
                  color: status === "needs" ? "status-warning" : "text-weak",
                  help: details.join(" · "),
                }),
              ]
            : []),
        ],
      ),
    ])
  }
  const buttons = busyButtons(() => changed.Fire())
  function list() {
    const current = get()
    const enabled = records.enabled.Get().shown
    const active = sources()
    const linear = active.includes("sprint")
    const git = active.includes("mine") || active.includes("requested")
    const reads = records.snapshot()
    const { sprint, lists, loading, listing, pendingStatuses, version } = reads
    const readingSprint = linear && (loading || !!sprint?.refreshing)
    const reading = !active.length || readingSprint || (git && listing)
    const query = current.query.trim()
    const all = queue(data, lists, enabled ? sprint : undefined)
    const { rows, counts, link } = matchingQueue(all, active, query)
    const entries = organize(rows, current.sort, link ? [] : current.collapsed, reader.comments.label)
    const blank = !entries.length && !link
    // An unasked read says nothing over loaded rows, and what went wrong last time stays until it's over.
    const busySprint = readingSprint && (reads.sprintAsked || (blank && sprint?.status !== "ok"))
    const busyLists = git && listing && (reads.listAsked || (blank && lists?.status !== "ok"))
    const busy = !active.length || busySprint || busyLists
    const error = (linear && !busySprint && reads.sprintError) || (git && !busyLists && reads.listError) || ""
    const loggedOut = (git && lists?.status === "logged-out") || (linear && sprint?.status === "logged-out")
    const problem = error || sourceProblem(git ? lists : undefined, linear ? sprint : undefined)
    // An error is shown without a spinner, even while other sources load.
    const working = !problem && busy
    let message = problem
    if (working) message = progressText(busyLists ? pendingStatuses : 0, busySprint ? sprint?.progress : undefined)
    const progress = progressText(git ? pendingStatuses : 0, readingSprint ? sprint?.progress : undefined)
    const notice = git && !message ? reads.listNotice : ""
    if (!message && !rows.length && !link) message = query ? "No matching pull requests" : "No open pull requests"
    const choices = [
      ["mine", "Mine"],
      ["requested", "Review requested"],
      ...(enabled ? [["sprint", "Sprint"]] : []),
      ["activity", "Activity"],
    ]
    // Rune anchors the first row when earlier groups arrive. Keep the
    // initial partial list separate, then reveal the saved last visible PR.
    const pending =
      mounted !== listKey() &&
      ((git && (!lists || (lists.partial && listing))) || (linear && (!sprint || sprint.refreshing)))
    const key = listKey() + (pending ? ":loading" : "")
    if (!pending && entries.length && mounted !== key) {
      mounted = key
      const index = entries.findIndex((entry) => entry.key === current.anchor)
      target = !current.top ? 0 : index >= 0 ? index : Math.min(entries.length - 1, Math.floor(current.top / 90) + 5)
    }
    return ui.col({ w: "full", h: "full", px: 8, pt: 10, pb: 8, gap: 8, clip: true }, [
      ui.row({ w: "full", px: 2, align: "center", gap: 6 }, [
        ui.field({
          key: "loom-pr-search",
          editor,
          keys: ["Enter", ...panels.shortcut()],
          grow: 1,
          minW: 0,
          placeholder: "Search pull requests or paste a PR link",
          icon: "magnifying-glass",
          clearable: !!query,
        }),
        buttons.icon({
          key: "loom-pr-refresh",
          help: reading ? progress : "Refresh",
          icon: "refresh",
          label: "Refresh",
          variant: "ghost-muted",
          size: "small",
          // A panel with nothing else in it says that it's loading.
          busy: reading && !(working && blank),
          disabled: reading,
          onPress: () => load(true),
        }),
        ui.iconButton({
          key: "loom-pr-sort",
          icon: "opencode-worktree-sidebar:loom-sort-" + (current.sort === "latest" ? "newest" : current.sort),
          label: `Sort by: ${sorts[current.sort]}`,
          variant: "ghost-muted",
          size: "small",
          onPress: () => void sort(),
        }),
      ]),
      ui.row({ w: "full", px: 2, gap: 4, wrap: true, align: "center" }, [
        ...choices.map(([id, text]) =>
          ui.button({
            key: "loom-source-" + id,
            text:
              id === "activity" || (id === "sprint" ? sprint?.status === "ok" : lists?.status === "ok")
                ? `${text} ${counts.get(id) ?? 0}`
                : text,
            pressed: active.includes(id),
            size: "small",
            variant: active.includes(id) ? "neutral" : "ghost-muted",
            onPress: () => toggle(id),
          }),
        ),
        ...(linear
          ? [
              ui.iconButton({
                key: "loom-teams",
                icon: "settings-gear",
                label: "Linear account and teams",
                size: "small",
                variant: "ghost-muted",
                onPress: () => {
                  panels.exit()
                  account()
                },
              }),
            ]
          : []),
      ]),
      ...(notice ? [statusLine(notice, { busy: false, px: 6, slot: 13, gap: 5, h: 24 })] : []),
      ...(message && blank
        ? [
            panelState(message, {
              key: "loom-pr-state",
              busy: working,
              actions: loggedOut ? [copyLogin(ctx, "loom-panel-")] : [],
            }),
          ]
        : []),
      // Its columns are those of the group headings below it.
      ...(message && !blank ? [statusLine(message, { busy: working, px: 6, slot: 13, gap: 5, h: 24 })] : []),
      ...(loggedOut && !blank ? [copyLogin(ctx, "loom-panel-")] : []),
      ...(link && !rows.length
        ? [ui.button({ key: "loom-pr-link", text: `${link.repo} #${link.number}`, onPress: () => preview(link) })]
        : []),
      ...(entries.length
        ? [
            queueList.list({
              key,
              w: "full",
              grow: 1,
              minH: 0,
              count: entries.length,
              gap: 7,
              estimatedRowHeight: 84,
              scrollToIndex: pending ? 0 : target,
              version: JSON.stringify([version, current.selected, data.generation()]),
              rowKey: (i) => (entries[i].kind === "heading" ? "loom-pr-group-" + entries[i].key : entries[i].key),
              renderRow: (i) => card(entries[i]),
              onScroll: (e) => scroll(key, e, entries),
              onVisibleRows: (e) => {
                if (e.last !== undefined && e.last > 0) scroll(key, e, entries, entries.at(e.last - 1)?.key)
              },
            }),
          ]
        : []),
    ])
  }
  /** @param {PanelProps} props */
  function render(props) {
    changed.Version()
    const current = get()
    if (!props.active || props.sessionId !== current.key) return ui.col({}, [])
    const full = Dialog.IsOpen("full-width")
    if (!current.selected) return list()
    if (!full && props.width < 580) return reader.render(current.selected, "queue", back, props.width)
    const max = full ? 620 : Math.max(232, props.width - 320)
    const initial = full ? 350 : Math.min(410, Math.max(272, props.width * 0.36))
    const size = Math.max(232, Math.min(max, current.width || initial))
    return ui.splitPane(
      {
        key: "loom-pr-split",
        label: "Pull requests and preview. Focus the divider and use Shift plus an arrow key to resize.",
        w: "full",
        h: "full",
        minSize: 232,
        maxSize: max,
        size,
        onResize: (e) => {
          if (e.size !== undefined && Number.isFinite(e.size)) update({ width: e.size })
        },
      },
      [list(), reader.render(current.selected, "queue", back, props.width - size)],
    )
  }
  panels.register(
    { id: "prs", title: "Pull requests", focus: () => void focus(), render },
    "Your pull requests, reviews and Linear tickets",
  )
  return { carry, watching }
}
/** @param {WindowContext} ctx @param {()=>void} exit @param {string} sessionId @param {import("../src/rpc/linear-types").SprintTicket} ticket @param {string} key */
function ticketButton(ctx, exit, sessionId, ticket, key) {
  const { Sessions, Composer, Toast } = ctx.services
  return ui.button({
    key: "loom-ticket-" + ticket.id + "-" + key,
    size: "small",
    text: "Add to composer",
    variant: "ghost-muted",
    onPress: () => {
      const session = Sessions.Routed()
      if (session?.serverId !== "local" || session.id !== sessionId) return
      if (!Composer.Active() || Composer.Composing()) return Toast.Error("Finish editing the current message first.")
      exit()
      Composer.InsertText(`${ticket.id} · ${ticket.title}\n`)
      Composer.Focus()
    },
  })
}
module.exports = { installDashboard, dashboardState }
