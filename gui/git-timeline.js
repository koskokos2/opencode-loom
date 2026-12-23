const { busyButtons } = require("./busy-buttons")
const { panelState } = require("./panel-state")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
/** @type {Record<string,string>} */
const text = require("./generated/git-text")
/** @typedef {RpcResults["gitActivity"]["entries"][number]} Entry */
/** @typedef {ReturnType<typeof import("./recovery").recovery>} Recovery */

/** @param {Entry} item @param {Set<string>} restored @param {I18nService} i18n */
function describe(item, restored, i18n) {
  const source = item.reflog ? "Git reflog" : "Loom"
  const action =
    text[(item.reflog && ["merge", "rebase"].includes(item.action) ? "activity." : "git.title.") + item.action] ||
    item.action
  const backup = !item.backup
    ? ""
    : !item.available
      ? text["activity.removed"]
      : restored.has(item.backup)
        ? text["activity.applied"]
        : item.ok && item.action !== "discard"
          ? text["activity.reapplied"]
          : text["activity.backup"]
  const branch = item.from && item.to && item.from !== item.to ? `${item.from} → ${item.to}` : item.to || item.from
  const info = [branch, item.after.slice(0, 7), source].filter(Boolean).join(" · ")
  const headline = item.subject ? `${action} · ${item.subject}` : action
  const facts = [
    headline,
    source + " · " + i18n.Date(item.at, "monthDayYearTime"),
    !item.reflog && `Duration: ${item.duration} ms`,
    item.before && `Before: ${item.from} ${item.before}`,
    item.after && `After: ${item.to} ${item.after}`,
    item.reason,
    backup,
    (item.backup || item.restored) && `Backup: ${item.backup || item.restored}`,
    item.destination && `Worktree: ${item.destination}`,
  ]
    .filter(Boolean)
    .join("\n")
  return {
    key: JSON.stringify([item.reflog, item.at, item.action, item.before, item.after]),
    item,
    action,
    headline,
    info,
    backup,
    facts,
    day: i18n.Date(item.at, "monthDayYear"),
    clock: i18n.Date(item.at, "time"),
    search: (facts + " " + info).toLowerCase(),
  }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {Recovery} recovery @param {(path:string,sha:string)=>void} inspect */
function installTimeline(ctx, data, recovery, inspect) {
  const logList = scrollFades(ctx)
  const { Dialog, System, Sessions, I18n } = ctx.services
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  let directory = ""
  let version = 0
  let loading = false
  let message = ""
  let filter = 0
  /** The `key` of the entry whose details show. */
  let expanded = ""
  /** Where the entry someone just expanded is. A refresh that moves it doesn't scroll back to it. */
  let reveal = -1
  /** @type {ReturnType<typeof describe>[]} */
  let rows = []
  function clear() {
    version++
    rows = []
    loading = false
    expanded = ""
    message = ""
  }
  ctx.Disposing.Connect(clear)
  async function refresh() {
    if (loading) return
    const token = ++version
    loading = true
    message = ""
    changed.Fire()
    try {
      const result = await data.rpc("gitActivity", { directory })
      if (token !== version) return
      const restored = new Set(result.entries.flatMap((item) => (item.restored ? [item.restored] : [])))
      reveal = -1
      rows = result.entries.map((item) => describe(item, restored, I18n))
      if (result.temporary) message = text["activity.temporary"]
    } catch {
      if (token === version) message = "Could not load Git activity."
    } finally {
      if (token === version) {
        loading = false
        changed.Fire()
      }
    }
  }
  /** @param {string} path */
  function open(path) {
    clear()
    directory = path
    editor.SetText("")
    filter = 0
    if (Dialog.IsOpen("switcher") || Dialog.IsOpen("git-backup") || Dialog.IsOpen("git-output")) Dialog.Close()
    Dialog.Open("git-activity")
    void refresh()
    task.defer(() => {
      if (Dialog.IsOpen("git-activity")) editor.Focus()
    })
  }
  editor.Changed.Connect(() => {
    expanded = ""
    changed.Fire()
  })
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") editor.SetText("")
  })
  /** @param {ReturnType<typeof describe>} row @param {number} index @param {boolean} heading */
  function entry(row, index, heading) {
    const { item, headline, info, clock, day, backup, facts } = row
    const showing = expanded === row.key
    const label = [info, item.reason, backup].filter(Boolean).join(" · ")
    const parts = []
    if (heading) parts.push(ui.text(day, { size: 12, weight: "semibold", color: "text-muted", mt: 14, mb: 5 }))
    parts.push(
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.box(
          { w: 7, h: 7, radius: 4, fill: !item.ok ? "status-danger" : backup ? "status-info" : "status-success" },
          [],
        ),
        ui.frame(
          {
            key: "loom-log-entry-" + index,
            role: "button",
            label: headline,
            focusable: true,
            grow: 1,
            minW: 0,
            h: 52,
            align: "center",
            direction: "row",
            gap: 6,
            hover: "surface-hover",
            radius: 6,
            px: 8,
            onPress: () => {
              expanded = showing ? "" : row.key
              reveal = showing ? -1 : index
              changed.Fire()
            },
          },
          [
            ui.icon(showing ? "chevron-down" : "chevron-right", { size: 12 }),
            ui.col({ grow: 1, minW: 0, gap: 3 }, [
              ui.text(headline, { size: 13, weight: "medium", truncate: true, help: headline }),
              ui.text(label, {
                size: 12,
                truncate: true,
                help: label,
                color: item.ok ? "text-muted" : "status-danger",
              }),
            ]),
            ui.text(clock, { size: 12, color: "text-muted" }),
          ],
        ),
        ...(item.available && item.backup
          ? [
              ui.button({
                key: "loom-log-backup-" + index,
                text: "View backup",
                size: "small",
                variant: "neutral",
                onPress: () => {
                  if (item.backup) {
                    clear()
                    inspect(directory, item.backup)
                  }
                },
              }),
            ]
          : []),
      ]),
    )
    if (showing)
      parts.push(
        ui.text(facts, { w: "full", size: 12, wrap: true, pad: 8 }),
        ui.row({ w: "full", gap: 5, wrap: true }, [
          ...(!item.ok
            ? [
                ui.button({
                  key: "loom-log-fix",
                  text: "Fix in new session",
                  size: "small",
                  variant: "neutral",
                  onPress: () =>
                    recovery.fix({
                      directory,
                      action: row.action,
                      at: item.at,
                      source: "Git activity",
                      state: { branch: item.from, head: item.before },
                      output: facts,
                    }),
                }),
              ]
            : []),
          ...(item.after
            ? [
                ui.button({
                  key: "loom-log-sha",
                  text: "Copy commit hash",
                  size: "small",
                  variant: "ghost",
                  onPress: () => System.CopyText(item.after),
                }),
              ]
            : []),
          ui.button({
            key: "loom-log-details",
            text: "Copy details",
            size: "small",
            variant: "ghost",
            onPress: () => System.CopyText(facts),
          }),
        ]),
      )
    return ui.col({ w: "full" }, parts)
  }
  function render() {
    const revision = changed.Version()
    const query = editor.Text().trim().toLowerCase()
    const all = rows.filter((r) => r.search.includes(query))
    const groups = [all, all.filter((r) => r.item.backup), all.filter((r) => !r.item.ok)]
    const selected = groups[filter]
    return ui.col({ w: "full", h: "full", gap: 7, pad: 16 }, [
      ui.text("Git activity · " + (directory.split(/[\\/]/).filter(Boolean).at(-1) || directory), {
        size: 16,
        weight: "semibold",
        truncate: true,
        help: directory,
      }),
      ui.row({ w: "full", gap: 5, align: "center" }, [
        ui.field({
          editor,
          key: "loom-log-search",
          placeholder: text["activity.placeholder"],
          grow: 1,
          minW: 0,
          clearable: true,
          keys: query ? ["Escape"] : [],
        }),
        buttons.icon({
          key: "loom-log-refresh",
          label: message ? "Retry" : "Refresh",
          icon: "refresh",
          // An empty list says that it's loading.
          busy: loading && !!rows.length,
          disabled: loading,
          onPress: () => void refresh(),
          variant: "ghost",
          size: "small",
        }),
      ]),
      ui.row(
        { gap: 4, w: "full" },
        ["All", "Backups", "Failed"].map((title, i) =>
          ui.button({
            key: "loom-log-" + i,
            text: `${title} · ${groups[i].length}`,
            pressed: filter === i,
            size: "small",
            variant: filter === i ? "neutral" : "ghost",
            onPress: () => {
              filter = i
              expanded = ""
              changed.Fire()
            },
          }),
        ),
      ),
      ...(message ? [ui.text(message, { color: "status-warning", size: 13, wrap: true, w: "full" })] : []),
      selected.length
        ? logList.list({
            // Desktop scrolls whenever the index changes. A list with another key starts at the top.
            key: `loom-log-rows-${filter}-${query}`,
            count: selected.length,
            grow: 1,
            minH: 0,
            w: "full",
            version: String(revision),
            estimatedRowHeight: 55,
            scrollToIndex: expanded && reveal >= 0 ? reveal : undefined,
            rowKey: (i) => `log-${filter}-${i}`,
            renderRow: (i) => entry(selected[i], i, !i || selected[i].day !== selected[i - 1].day),
          })
        : panelState(
            loading
              ? "Loading"
              : query
                ? text["activity.empty"]
                : [text["activity.none"], text["activity.noBackups"], text["activity.noFailures"]][filter],
            { key: "loom-log-state", busy: loading },
          ),
    ])
  }
  ctx.AddDialog({ id: "git-activity", title: "Git activity", size: "large", render, onDismiss: clear })
  ctx.AddCommand({
    id: "git-activity",
    title: "Loom: Git activity",
    enabled: () => Sessions.Routed()?.serverId === "local" && !Dialog.AnyOpen(),
    run: () => {
      const s = Sessions.Routed()
      if (s?.serverId === "local" && s.directory) open(s.directory)
    },
  })
  return open
}
module.exports = { installTimeline }
