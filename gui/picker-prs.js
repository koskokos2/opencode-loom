const { busyButtons } = require("./busy-buttons")
const { statusLine } = require("./panel-state")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { pickerKeys, sessionKeys } = require("./picker-keys")
const { choiceChip, emptyResults, copyLogin } = require("./picker-controls")
const { clusterByTicket } = require("./generated/pr-queue")
const { queue, matchingQueue, facts } = require("./pr-dashboard-model")
const { prMark } = require("./pr-mark")
const { relativeTime } = require("./generated/agent-activity")
const { prSelection } = require("./pr-selection")
const { onLocalConnection } = require("./server-events")

/** @param {WindowContext} ctx @param {TreeData} data
 * @param {ReturnType<typeof import("./pr-data").createPrData>} records
 * @param {ReturnType<typeof import("./pr-reader").installReader>} reader
 * @param {ReturnType<typeof import("./pr-dashboard").installDashboard>["carry"]} carry
 * @param {()=>void} account */
function createPrPicker(ctx, data, records, reader, carry, account) {
  const popupList = scrollFades(ctx, "surface-1")
  const { Dialog, Layout, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  const popup = { source: "mine", editor: ctx.CreateEditor() }
  let showingPrs = false
  let searchingSprint = false
  const watching = () => (searchingSprint || (showingPrs && popup.source === "sprint")) && Dialog.IsOpen("switcher")
  const selection = prSelection(
    popup.editor,
    reader,
    () => showingPrs && Dialog.IsOpen("switcher"),
    () => changed.Fire(),
    () => ctx.services.System.Now(),
  )
  /** @param {typeof popup} view @param {boolean} [force] @param {boolean} [recheck] @param {boolean} [opening] */
  function load(view, force = false, recheck = false, opening = false) {
    const asked = force || opening
    if (view.source === "sprint" && records.enabled.Get().shown) void records.readSprint(force, false, recheck, asked)
    else void records.readLists(force, asked)
  }
  /** @param {string} id */
  function selectSource(id) {
    popup.source = id
    selection.reset()
    popup.editor.Focus()
    changed.Fire()
    load(popup, false, true, true)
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
    if (!showingPrs || !Dialog.IsOpen("switcher") || popup.source !== "sprint") return
    // Turning Sprint off or on swaps the list between Mine and Sprint.
    selection.reset()
    load(popup, false, true)
  })
  onLocalConnection(ctx, (connected) => {
    if (!connected) return
    if (showingPrs && Dialog.IsOpen("switcher")) load(popup)
  })
  function openPanel() {
    const session = Sessions.Routed()
    if (!session) return
    if (Dialog.IsOpen("switcher")) {
      carry(popup.source, popup.editor.Text())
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
    const reads = records.snapshot()
    const { sprint, lists, loading, listing, pendingStatuses, version } = reads
    const enabled = records.enabled.Get().shown
    const source = !enabled && view.source === "sprint" ? "mine" : view.source
    const linear = source === "sprint"
    const reading = !source || (linear ? loading || !!sprint?.refreshing : listing)
    const query = view.editor.Text().trim().toLowerCase()
    const all = queue(data, lists, enabled ? sprint : undefined)
    const { rows, link, counts } = matchingQueue(all, [source], query, true)
    const clusters = clusterByTicket(rows)
    const { highlighted, clusterIndex } = selection.update(query, clusters)
    const result = linear ? sprint : lists
    const blank = !rows.length && !link
    const asked = linear ? reads.sprintAsked : reads.listAsked
    const busy = reading && (asked || (blank && result?.status !== "ok"))
    // What went wrong last time stays until an unasked read is over.
    let message = busy ? "" : linear ? reads.sprintError : reads.listError
    if (!message && result?.status !== "ok") {
      if (busy) message = linear ? "Connecting to Linear" : "Loading pull requests"
      else if (result?.status === "needs-auth") message = "Sign in to Linear to see Sprint."
      else if (result?.status === "unavailable") message = "Linear tools unavailable. Check your MCP connection."
      else if (result?.status === "missing") message = "Install the GitHub CLI to list pull requests."
      else if (result?.status === "logged-out") message = "Sign in to the GitHub CLI to list pull requests."
      else if (result) message = result.message || "Could not list pull requests"
    }
    if (!message && busy && linear && sprint?.refreshing) {
      const progress = sprint.progress
      message = progress?.step === "links" ? `Checking links: ${progress.done} of ${progress.total}` : "Loading tickets"
    }
    if (!message && busy)
      message =
        pendingStatuses && !linear ? `Checking reviews and builds for ${pendingStatuses} PRs` : "Loading pull requests"
    // It shares the line above the rows with what's loading, but an empty list still says that it's empty.
    const notice = !linear && !message ? reads.listNotice : ""
    if (!message && blank && !busy) message = query ? "No matching pull requests" : "No open pull requests"
    const sources = [
      { id: "mine", title: "Mine" },
      { id: "requested", title: "Review requested" },
    ]
    if (enabled) sources.push({ id: "sprint", title: "Sprint" })
    const chips = sources.map(({ id, title }) => {
      const loaded = (id === "sprint" ? sprint : lists)?.status === "ok"
      return choiceChip(prefix + "source-" + id, title, source === id, () => selectSource(id), {
        count: loaded ? (counts.get(id) ?? 0) : undefined,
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
        ui.row({ pad: 2, radius: 7, fill: "surface-1", wrap: true }, chips),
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
                onPress: account,
              }),
            ]
          : []),
        buttons.icon({
          key: prefix + "refresh",
          label: "Refresh",
          help: reading ? (busy && message) || "Loading pull requests" : "Refresh",
          icon: "refresh",
          size: "small",
          variant: "ghost-muted",
          // An empty list says that it's loading.
          busy: (linear ? loading : listing) && !(busy && blank),
          disabled: linear ? loading : listing,
          onPress: () => {
            load(view, true)
            // The pressed icon gives way to a spinner, which can't hold the keyboard.
            view.editor.Focus()
          },
        }),
      ]),
      ...(notice ? [statusLine(notice, { busy: false, px: 10, slot: 10, gap: 8, h: 24 })] : []),
      ...(message
        ? [
            blank
              ? emptyResults(popupList, message, busy)
              : statusLine(message, { busy, px: 10, slot: 10, gap: 8, h: 24 }),
          ]
        : []),
      ...((linear ? reads.sprintSignedOut : lists?.status === "logged-out") ? [copyLogin(ctx, prefix)] : []),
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
              scrollToIndex: clusterIndex < 0 ? undefined : clusterIndex,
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
    watching,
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
      if (visible) load(popup, false, true, true)
    },
  }
}
module.exports = { createPrPicker }
