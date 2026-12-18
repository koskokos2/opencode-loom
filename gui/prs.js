const ui = require("@opencode/ui")
const { pickerKeys } = require("./picker-keys")
const { prQueue, matchesQueue, clusterByTicket } = require("./generated/pr-queue")
const { createPrData } = require("./pr-data")
const { installLinear } = require("./linear")
const { panelViews } = require("./pr-views")

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels */
function installPrs(ctx, data, panels) {
  const { Dialog, Layout, Sessions, System } = ctx.services
  const changed = ctx.CreateSignal()
  const makeView = () => ({ source: "mine", editor: ctx.CreateEditor() })
  const popup = makeView()
  const panel = makeView()
  panel.editor.KeyPressed.Connect(() => panels.toggle())
  const views = panelViews(ctx)
  let panelSession = ""
  function remember(explicit = false) {
    if (panelSession === Sessions.Routed()?.id) views.set(panelSession, panel.source, panel.editor.Text(), explicit)
  }
  panel.editor.Changed.Connect(() => remember())
  let choosing = 0
  let disposed = false
  let showingPrs = false
  let searchingSprint = false
  const watching = () =>
    ((searchingSprint || (showingPrs && popup.source === "sprint")) && Dialog.IsOpen("switcher")) ||
    (panel.source === "sprint" && Layout.PanelState("prs") === "visible")
  const records = createPrData(ctx, data, watching)
  const account = installLinear(ctx, data.rpc, records)
  /** @param {typeof popup} view @param {boolean} [force] @param {boolean} [recheck] */
  function load(view, force = false, recheck = false) {
    if (view.source === "sprint" && records.enabled.Get().shown) void records.readSprint(force, false, recheck)
    else void records.readLists(force)
  }
  async function focusPanel() {
    const session = Sessions.Routed()?.id
    if (!session) return
    if (session === panelSession && panel.source) return load(panel, false, true)
    const token = ++choosing
    panelSession = session
    const previous = views.get(session)
    panel.source = ""
    panel.editor.SetText(previous?.query || "")
    const source = previous?.sources.find((item) => item !== "activity")
    if (source) {
      panel.source = source
      changed.Fire()
      return load(panel, false, true)
    }
    changed.Fire()
    const sprint =
      records.enabled.Get().shown &&
      (await data.rpc("linearAvailable", {}).then(
        (r) => r.available,
        () => false,
      ))
    if (disposed || token !== choosing || session !== Sessions.Routed()?.id) return
    panelSession = session
    panel.source = sprint && records.enabled.Get().shown ? "sprint" : "mine"
    changed.Fire()
    if (Layout.PanelState("prs") === "visible") load(panel, false, true)
  }
  records.enabled.Changed.Connect(() => {
    if (!records.enabled.Get().shown && watching()) void records.readLists()
  })
  ctx.services.Server.Connected.Connect((connected) => {
    choosing++
    if (!connected) return
    if (Layout.PanelState("prs") === "visible") void focusPanel()
    if (showingPrs && Dialog.IsOpen("switcher")) load(popup)
  })
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  function openPanel() {
    const session = Sessions.Routed()
    if (!session) return
    if (Dialog.IsOpen("switcher")) {
      choosing++
      panelSession = session.id
      panel.source = popup.source
      panel.editor.SetText(popup.editor.Text())
      remember(true)
      Dialog.Close()
    }
    Layout.OpenPanel("prs")
  }
  /** @param {QueueItem} row @param {string} prefix */
  function card(row, prefix) {
    const pr = row.pr
    const facts = [
      pr.state === "draft" ? "Draft" : "",
      pr.review,
      pr.checks,
      row.author ? "@" + row.author : "",
    ].filter(Boolean)
    return ui.frame(
      {
        key: prefix + "pr-" + row.key,
        role: "button",
        focusable: true,
        w: "full",
        px: 9,
        py: 8,
        gap: 4,
        radius: 6,
        hover: "surface-hover",
        label: pr.title,
        help: "Open on GitHub",
        onPress: () => {
          if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(pr.url)) System.OpenExternal(pr.url)
        },
      },
      [
        ui.text(`${pr.repo} #${pr.number}`, { size: 12, color: "text-muted", truncate: true }),
        ui.text(pr.title, { size: 14, weight: "medium", color: "text-strong", truncate: true }),
        ui.text([pr.branch, ...facts].join(" · "), { size: 12, color: "text-muted", truncate: true }),
      ],
    )
  }
  /** @param {typeof popup} view */
  function render(view) {
    changed.Version()
    const prefix = view === panel ? "loom-" : "loom-popup-"
    const { sprint, lists, loading, listing, sprintError, listError, version } = records.snapshot()
    const enabled = records.enabled.Get().shown
    const source = !enabled && view.source === "sprint" ? "mine" : view.source
    const linear = source === "sprint"
    const busy = !source || (linear ? loading || !!sprint?.refreshing : listing)
    const query = view.editor.Text().trim().toLowerCase()
    const rows = prQueue(linear ? undefined : lists, [], linear ? sprint?.tickets || [] : []).filter(
      (row) =>
        row.sources.has(linear ? "sprint" : source === "requested" ? "requested" : "mine") && matchesQueue(row, query),
    )
    const clusters = clusterByTicket(rows)
    const result = linear ? sprint : lists
    let message = !source ? "Loading pull requests…" : linear ? sprintError : listError
    if (!message && result?.status !== "ok") {
      if (busy) message = linear ? "Connecting to Linear…" : "Loading pull requests…"
      else if (result?.status === "needs-auth") message = "Sign in to Linear to see Sprint."
      else if (result?.status === "unavailable") message = "Linear tools unavailable. Check your MCP connection."
      else if (result?.status === "missing") message = "Install the GitHub CLI to list pull requests."
      else if (result?.status === "logged-out") message = "Sign in to the GitHub CLI to list pull requests."
      else if (result) message = result.message || "Could not list pull requests"
    }
    if (!message && linear && sprint?.refreshing) {
      const progress = sprint.progress
      message =
        progress?.step === "links" ? `Checking links: ${progress.done} of ${progress.total}` : "Loading tickets…"
    }
    if (!message && !rows.length && !busy) message = query ? "No matching pull requests" : "No open pull requests"
    const sources = [
      { id: "mine", title: "Mine" },
      { id: "requested", title: "Review requested" },
    ]
    if (enabled) sources.push({ id: "sprint", title: "Sprint" })
    const buttons = sources.map(({ id, title }) =>
      ui.button({
        key: prefix + "source-" + id,
        text: title,
        size: "small",
        variant: source === id ? "neutral" : "ghost-muted",
        pressed: source === id,
        onPress: () => {
          if (view === panel) {
            choosing++
            panelSession = Sessions.Routed()?.id || ""
          }
          view.source = id
          if (view === panel) remember(true)
          changed.Fire()
          load(view, false, true)
        },
      }),
    )
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 6, clip: true }, [
      ui.row({ align: "center", gap: 5, w: "full" }, [
        ui.field({
          key: prefix + "pr-search",
          editor: view.editor,
          keys: view === popup ? pickerKeys : panels.shortcut(),
          grow: 1,
          minW: 0,
          placeholder: "Search pull requests",
          icon: "magnifying-glass",
          clearable: !!query,
        }),
        ui.button({
          text: "Refresh",
          size: "small",
          variant: "ghost",
          disabled: linear ? loading : listing,
          onPress: () => load(view, true),
        }),
      ]),
      ui.row({ w: "full", gap: 2, align: "center" }, [
        ...buttons,
        ...(linear
          ? [
              ui.iconButton({
                key: prefix + "teams",
                label: "Linear account and teams",
                icon: "settings-gear",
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
      ...(message
        ? [
            ui.row({ align: "center", gap: 6, px: 8, w: "full" }, [
              ...(busy ? [ui.loader({ size: 14 })] : []),
              ui.text(message, { size: 13, color: "text-muted", truncate: true, grow: 1, minW: 0, help: message }),
            ]),
          ]
        : []),
      ...(clusters.length
        ? [
            ui.virtualList({
              key: prefix + "pr-list" + (view === panel ? ":" + panelSession + ":" + source : ""),
              grow: 1,
              minH: 0,
              w: "full",
              count: clusters.length,
              estimatedRowHeight: 84,
              version: JSON.stringify([version, source, query]),
              rowKey: (i) => prefix + "cluster-" + clusters[i].key,
              renderRow: (i) => {
                const { ticket, rows: items } = clusters[i]
                return ui.col({ w: "full", gap: 2 }, [
                  ...(ticket
                    ? [
                        ui.text(`${ticket.id} · ${ticket.title}`, {
                          size: 12,
                          weight: "semibold",
                          px: 9,
                          pt: 9,
                          truncate: true,
                        }),
                      ]
                    : []),
                  ...items.map((item) => card(item, prefix)),
                ])
              },
            }),
          ]
        : []),
    ])
  }
  panels.register(
    {
      id: "prs",
      title: "Pull requests",
      focus: () => void focusPanel(),
      render: (props) => {
        changed.Version()
        return ui.col(
          { key: "loom-prs", w: "full", h: "full", pad: 10 },
          panelSession === props.sessionId ? [render(panel)] : [],
        )
      },
    },
    "Your pull requests, reviews and Linear tickets",
  )
  ctx.AddCommand({ id: "prs", title: "Loom: Pull requests", enabled: () => !!Sessions.Routed(), run: openPanel })
  return {
    openPanel,
    records,
    /** @param {boolean} active */
    searchSprint(active) {
      searchingSprint = active
    },
    editor: popup.editor,
    render: () => render(popup),
    /** @param {boolean} visible */
    show(visible) {
      showingPrs = visible
      if (visible) load(popup, false, true)
    },
  }
}
module.exports = { installPrs }
