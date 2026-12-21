const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pickerKeys, sessionKeys } = require("./picker-keys")
const { choiceChip, emptyResults, copyLogin } = require("./picker-controls")
const { clusterByTicket } = require("./generated/pr-queue")
const { queue, filter, pasted, facts } = require("./pr-dashboard-model")
const { prMark } = require("./pr-mark")
const { relativeTime } = require("./generated/agent-activity")
const { createPrData } = require("./pr-data")
const { installLinear } = require("./linear")
const { installReader } = require("./pr-reader")
const { installDashboard } = require("./pr-dashboard")
const { prSelection } = require("./pr-selection")

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./panels").installPanels>} panels @param {ReturnType<typeof import("./review-picker").installReview>} review */
function installPrs(ctx, data, panels, review) {
  const popupList = scrollFades(ctx, "surface-1")
  const { Dialog, Layout, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const popup = { source: "mine", editor: ctx.CreateEditor() }
  let showingPrs = false
  let searchingSprint = false
  /** @returns {boolean} */
  const watching = () =>
    ((searchingSprint || (showingPrs && popup.source === "sprint")) && Dialog.IsOpen("switcher")) || panel.watching()
  const records = createPrData(ctx, data, watching)
  const account = installLinear(ctx, data.rpc, records)
  const reader = installReader(ctx, data, panels, review, records.merges, () => {
    void records.readLists(true)
    if (records.enabled.Get().shown && watching()) void records.readSprint(true)
  })
  const panel = installDashboard(ctx, data, panels, records, account, reader)
  const selection = prSelection(
    popup.editor,
    reader,
    () => showingPrs && Dialog.IsOpen("switcher"),
    () => changed.Fire(),
  )
  /** @param {typeof popup} view @param {boolean} [force] @param {boolean} [recheck] */
  function load(view, force = false, recheck = false) {
    if (view.source === "sprint" && records.enabled.Get().shown) void records.readSprint(force, false, recheck)
    else void records.readLists(force)
  }
  /** @param {string} id */
  function selectSource(id) {
    popup.source = id
    selection.reset()
    popup.editor.Focus()
    changed.Fire()
    load(popup, false, true)
  }
  // Let the field handle cursor movement as soon as a query is present.
  popup.editor.KeyPressed.Connect((key) => {
    if (
      !showingPrs ||
      !Dialog.IsOpen("switcher") ||
      popup.editor.Text() ||
      (key !== "ArrowLeft" && key !== "ArrowRight")
    )
      return
    const ids = records.enabled.Get().shown ? ["mine", "requested", "sprint"] : ["mine", "requested"]
    const at = Math.max(0, ids.indexOf(popup.source))
    const next = ids[at + (key === "ArrowLeft" ? -1 : 1)]
    if (next) selectSource(next)
  })
  records.enabled.Changed.Connect(() => {
    if (!records.enabled.Get().shown && watching()) void records.readLists()
  })
  ctx.services.Server.Connected.Connect((connected) => {
    if (!connected) return
    if (showingPrs && Dialog.IsOpen("switcher")) load(popup)
  })
  function openPanel() {
    const session = Sessions.Routed()
    if (!session) return
    if (Dialog.IsOpen("switcher")) {
      panel.carry(popup.source, popup.editor.Text())
      Dialog.Close()
    }
    Layout.OpenPanel("prs")
  }
  /** @param {QueueItem} row @param {string} prefix @param {boolean} selected */
  function card(row, prefix, selected) {
    const pr = row.pr
    const unread = reader.comments.label(pr)
    const details = [...facts(pr, row.sources.has("requested"), unread), row.author ? "@" + row.author : ""].filter(
      Boolean,
    )
    return ui.frame(
      {
        key: prefix + "pr-" + row.key,
        role: "button",
        focusable: true,
        w: "full",
        direction: "row",
        align: "center",
        px: 8,
        py: 4,
        gap: 6,
        radius: 8,
        selected,
        hover: "surface-hover",
        label: pr.title,
        help: [pr.title, `${pr.repo} #${pr.number}`, pr.branch, ...details].join("\n"),
        onPress: () => reader.open(pr),
        onContextMenu: (e) => selection.actions(row, e),
      },
      [
        prMark(pr, unread),
        ui.col({ grow: 1, minW: 0, gap: 2 }, [
          ui.text(pr.title, { size: 13, color: "text-strong", truncate: true }),
          ui.row({ w: "full", gap: 4, align: "center" }, [
            ui.text(`${pr.repo} #${pr.number}`, { size: 11, color: "text-muted", truncate: true, minW: 0 }),
            ...(details.length
              ? [
                  ui.text("· " + details.join(" · "), {
                    size: 11,
                    color: "text-muted",
                    grow: 1,
                    minW: 0,
                    truncate: true,
                  }),
                ]
              : []),
          ]),
        ]),
        ...(row.updated
          ? [ui.text(relativeTime(row.updated, ctx.services.System.Now()), { size: 11, color: "text-faint" })]
          : []),
      ],
    )
  }
  /** @param {typeof popup} view */
  function render(view) {
    changed.Version()
    const prefix = "loom-popup-"
    const { sprint, lists, loading, listing, pendingStatuses, sprintError, listError, version } = records.snapshot()
    const enabled = records.enabled.Get().shown
    const source = !enabled && view.source === "sprint" ? "mine" : view.source
    const linear = source === "sprint"
    const busy = !source || (linear ? loading || !!sprint?.refreshing : listing)
    const query = view.editor.Text().trim().toLowerCase()
    const link = pasted(query)
    const all = queue(data, lists, enabled ? sprint : undefined)
    const rows = filter(all, [source], query)
    const clusters = clusterByTicket(rows)
    const { highlighted, clusterIndex } = selection.update(query, clusters)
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
    if (!message && busy)
      message =
        pendingStatuses && !linear
          ? `Checking reviews and builds for ${pendingStatuses} PRs…`
          : "Loading pull requests…"
    if (!message && !rows.length && !busy && !link)
      message = query ? "No matching pull requests" : "No open pull requests"
    const sources = [
      { id: "mine", title: "Mine" },
      { id: "requested", title: "Review requested" },
    ]
    if (enabled) sources.push({ id: "sprint", title: "Sprint" })
    const buttons = sources.map(({ id, title }) => {
      const loaded = (id === "sprint" ? sprint : lists)?.status === "ok"
      return choiceChip(prefix + "source-" + id, title, source === id, () => selectSource(id), {
        count: loaded ? filter(all, [id], "").length : undefined,
      })
    })
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 6, clip: true }, [
      ui.row({ align: "center", gap: 5, w: "full" }, [
        ui.field({
          key: prefix + "pr-search",
          editor: view.editor,
          keys: [
            ...pickerKeys,
            ...sessionKeys(ctx),
            "ArrowUp",
            "ArrowDown",
            ...(!view.editor.Text() ? ["ArrowLeft", "ArrowRight"] : []),
            "Shift+Enter",
            "mod+.",
            ...(query ? ["Escape"] : []),
          ],
          grow: 1,
          minW: 0,
          placeholder: "Search pull requests or paste a PR link",
          clearable: !!query,
        }),
      ]),
      ui.row({ w: "full", gap: 8, pb: 2, align: "center", wrap: true }, [
        ui.row({ pad: 2, radius: 7, fill: "surface-1", wrap: true }, buttons),
        ui.box({ grow: 1 }, []),
        ...(Sessions.Routed()
          ? [
              ui.iconButton({
                key: "loom-panel-open",
                label: "Open in panel",
                icon: "opencode-worktree-sidebar:loom-expand-h",
                size: "small",
                variant: "ghost-muted",
                onPress: openPanel,
              }),
            ]
          : []),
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
        ui.iconButton({
          key: prefix + "refresh",
          label: "Refresh",
          help: busy && message ? message : "Refresh",
          icon: "refresh",
          size: "small",
          variant: "ghost-muted",
          disabled: linear ? loading : listing,
          onPress: () => load(view, true),
        }),
      ]),
      ...(message
        ? [
            !rows.length && !link
              ? emptyResults(popupList, message, busy)
              : ui.row({ align: "center", gap: 8, px: 10, py: 2, w: "full" }, [
                  ...(busy ? [ui.loader({ size: 14 })] : []),
                  ui.text(message, { size: 13, color: "text-muted", truncate: true, grow: 1, minW: 0, help: message }),
                ]),
          ]
        : []),
      ...(result?.status === "logged-out" ? [copyLogin(ctx, prefix)] : []),
      ...(link && !rows.length
        ? [
            ui.button({
              text: `${link.repo} #${link.number}`,
              onPress: () => reader.open(link),
            }),
          ]
        : []),
      ...(clusters.length
        ? [
            popupList.list({
              key: prefix + "pr-list",
              grow: 1,
              minH: 0,
              w: "full",
              count: clusters.length,
              estimatedRowHeight: 42,
              version: JSON.stringify([version, source, query, data.generation(), highlighted]),
              scrollToIndex: clusterIndex,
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
                  ...items.map((item) => card(item, prefix, item.key === highlighted)),
                ])
              },
            }),
          ]
        : []),
    ])
  }
  ctx.AddCommand({ id: "prs", title: "Loom: Pull requests", enabled: () => !!Sessions.Routed(), run: openPanel })
  return {
    openPanel,
    reader,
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
      if (!visible) selection.reset()
      if (visible) load(popup, false, true)
    },
  }
}
module.exports = { installPrs }
