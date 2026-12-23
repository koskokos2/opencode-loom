const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { savedValue } = require("./stores")
const { notices, partition, midnight, afterChecks } = require("./inbox-model")
const { checksWait } = require("./generated/pr-queue")
const { snoozedRequests } = require("./inbox-requests")
const { pickerKeys, step, rowAt, sessionKeys } = require("./picker-keys")
const { mark } = require("./activity")
const { choiceChip } = require("./picker-controls")
const { prStatus, prStatusRow } = require("./inbox-status")

/** @typedef {import("./inbox-model").Notice} Notice */
/** @typedef {import("./inbox-model").Rule} Rule */
/** @typedef {ReturnType<typeof import("./pr-data").createPrData>} Records */

/** @param {WindowContext} ctx @param {TreeData} data @param {Records} records @param {TreeView} tree @param {(pr:BranchPr)=>string} unreadOf */
function inboxState(ctx, data, records, tree, unreadOf) {
  const { Store, System, I18n } = ctx.services
  /** @type {StoreValue<{list:Rule[]}>} */
  const rules = savedValue(Store, "snoozed", { list: [] })
  const requests = snoozedRequests(ctx, data, rules)
  const wait = checksWait()
  const changed = ctx.CreateSignal()
  /** @type {TaskHandle|undefined} */
  let timer
  /** @type {TaskHandle|undefined} */
  let cleanup
  /** @type {{generation:number,version:number,saved:number,entries:Notice[],view:ReturnType<typeof partition>,expires:number}|undefined} */
  let cache
  function reset() {
    timer?.cancel()
    cache = undefined
    changed.Fire()
  }
  rules.Changed.Connect(reset)
  // A successful check can remove the notice altogether. Retire its
  // snooze even when the picker is closed, before another check starts.
  /** @param {Pick<BranchPr,"repo"|"number"|"checks">[]} prs */
  function checked(prs) {
    const { list } = rules.Get()
    const keep = afterChecks(list, prs)
    if (keep.length !== list.length) rules.Set({ list: keep })
  }
  data.onBranchPrs((prs) => {
    checked(prs)
    records.branchesRead(prs)
  })
  records.onLists(checked)
  ctx.Disposing.Connect(() => {
    timer?.cancel()
    cleanup?.cancel()
  })
  function read() {
    changed.Version()
    data.groups()
    const generation = data.generation()
    const { lists, version } = records.snapshot()
    const saved = rules.Version()
    const now = System.Now()
    if (
      cache &&
      cache.generation === generation &&
      cache.version === version &&
      cache.saved === saved &&
      cache.expires > now
    )
      return cache
    const entries = notices(data, lists, tree.git.failures.values(), records.merges.list(), unreadOf)
    const { list } = rules.Get()
    const view = partition(entries, list, now, wait)
    // Never mutate a store during render. Check the version again in case
    // another window snoozed something before the deferred write.
    cleanup?.cancel()
    if (view.keep.length !== list.length || view.keep.some((rule, i) => rule !== list[i]))
      cleanup = task.defer(() => {
        if (saved === rules.Version() && generation === data.generation() && version === records.snapshot().version)
          rules.Set({ list: view.keep })
      })
    const expires = Math.min(...view.keep.filter((rule) => rule.until > 0).map((rule) => rule.until), wait.next(now))
    timer?.cancel()
    if (Number.isFinite(expires))
      timer = task.delay(Math.max(0.05, (expires - now) / 1000), () => {
        timer = undefined
        reset()
      })
    cache = { generation, version, saved, entries, view, expires }
    return cache
  }
  /** Keeps the version the person chose from, so an update that arrived while the menu was open counts as one.
   * @param {Notice} row @param {string} choice @returns {boolean} False when such an update has already ended the snooze. */
  function snooze(row, choice) {
    const now = System.Now()
    const list = rules.Get().list.filter((rule) => rule.key !== row.key && (rule.until <= 0 || rule.until > now))
    if (choice !== "restore") {
      const until =
        choice === "tomorrow" ? midnight(now, (t) => I18n.Date(t, "monthDayYear")) : choice === "checks" ? -1 : 0
      const rule = { key: row.key, version: row.version, until }
      const item = read().entries.find((entry) => entry.key === row.key)
      if (item && partition([item], [rule], now, wait).visible.length) return false
      list.push(rule)
    }
    rules.Set({ list: list.slice(-200) })
    return true
  }
  return { read, snooze, watch: requests.watch }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree @param {ReturnType<typeof import("./prs").installPrs>} prs @param {()=>void} open */
function createInbox(ctx, data, tree, { records, reader }, open) {
  const noticeList = scrollFades(ctx, "surface-1")
  const { Dialog, Menu, Tabs, Server, Toast } = ctx.services
  const { read, snooze, watch } = inboxState(ctx, data, records, tree, reader.comments.label)
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  let mode = "all"
  let last = ""
  let chosen = ""
  /** @type {Notice[]} */
  let rows = []
  let cursor = 0
  function reset() {
    chosen = ""
    cursor = 0
    changed.Fire()
  }
  function clear() {
    mode = "all"
    editor.SetText("")
    reset()
  }
  function start() {
    if (Server.IsLive()) void records.readLists()
  }
  /** @param {Notice} row @param {UiEvent} [event] @param {boolean} [later] */
  async function menu(row, event, later = false) {
    const sleeping = mode === "snoozed"
    if (sleeping && later) return void snooze(row, "restore")
    const session =
      !later && row.kind === "session"
        ? tree.sessionOptions(event, row.item, row.folder, data.unread().has(row.item.id), true)
        : undefined
    const title =
      row.kind === "pr"
        ? `Open PR #${row.pr.number}`
        : row.kind === "failure"
          ? "Show Git output"
          : row.kind === "collision"
            ? "Compare edits"
            : "Changes"
    const choice = await Menu.OpenAsync({
      ...(event ? { x: event.x, y: event.y } : { anchorKey: "loom-later-" + noticeKey(row) }),
      items: [
        ...(sleeping
          ? [{ id: "restore", title: "Restore" }]
          : [
              { id: "tomorrow", title: "Until tomorrow" },
              { id: "update", title: "Until the next update" },
              ...(row.checks === "running" ? [{ id: "checks", title: "Until checks finish" }] : []),
            ]),
        ...(session?.items ?? []),
        ...(later || session
          ? []
          : /** @type {MenuEntry[]} */ ([
              { kind: "separator" },
              { id: "open", title },
              ...(row.kind === "git" ? [{ id: "folder", title: "Folder actions" }] : []),
              ...(row.kind === "pr" ? [{ id: "copy", title: "Copy PR link" }] : []),
            ])),
      ],
    })
    if (!choice || sleeping !== (mode === "snoozed") || !Dialog.IsOpen("switcher")) return
    editor.Focus()
    if (choice === "open") return visit(row)
    if (choice === "copy" && row.kind === "pr") return ctx.services.System.CopyText(row.pr.url)
    if (choice === "folder" && row.kind === "git") return tree.folderMenu(row.folder, true, event)
    if (["restore", "tomorrow", "update", "checks"].includes(choice)) {
      if (!snooze(row, choice)) Toast.Show({ title: "This item changed in the meantime, so it wasn't snoozed." })
      return
    }
    return session?.run(choice)
  }
  /** @param {Notice} row */
  function visit(row) {
    const item = read().entries.find((e) => e.key === row.key) ?? (row.kind === "pr" ? row : undefined)
    if (!item) return void Toast.Show({ title: "This item is no longer in the Inbox." })
    if (item.kind === "collision") return tree.compare(item.conflict)
    if (item.kind === "failure") return tree.git.show(item.run)
    if (item.kind === "git") return void data.changes.restore(item.folder.path)
    if (item.kind === "session" && !item.request)
      return tree.select({ key: item.key, group: item.folder, item: item.item }, Dialog.IsOpen("switcher"))
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    if (item.kind === "pr") tree.openPr(item.pr)
    if (item.kind === "session" && item.request) Tabs.Open({ sessionId: item.request, server: "local" })
  }
  function next() {
    const { needs } = read().view
    if (!needs.length) return open()
    const row = needs[(needs.findIndex((r) => r.key === last) + 1) % needs.length]
    last = row.key
    visit(row)
  }
  ctx.AddCommand({
    id: "inbox-next",
    title: "Loom: Next item needing attention",
    bind: "mod+alt+n",
    editable: true,
    enabled: () => !ctx.services.Composer.Composing() && (!Dialog.AnyOpen() || Dialog.IsOpen("switcher")),
    run: next,
  })
  editor.Changed.Connect(reset)
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") return editor.SetText("")
    if (!rows.length) return
    if (key === "Shift+Enter" || key === "mod+.") {
      const row = rowAt(rows, cursor)
      return void (row && menu(row))
    }
    if (key !== "ArrowUp" && key !== "ArrowDown") return
    cursor = step(cursor, key, rows.length)
    chosen = rows[cursor].key
    changed.Fire()
  })
  function render() {
    const revision = changed.Version()
    const { view, generation, version, saved } = read()
    const filter = editor.Text().trim().toLowerCase()
    const sleeping = mode === "snoozed"
    const source = sleeping ? view.snoozed : view.visible
    const filtered = source.filter(
      (r) =>
        (mode !== "sessions" || r.kind === "session") &&
        (!filter || `${r.title} ${r.detail}`.toLowerCase().includes(filter)),
    )
    const sections = [
      ["needs", "Needs you"],
      ["ready", "Ready"],
      ["running", "Running"],
    ]
    /** @type {Map<number,string>} */
    const headings = new Map()
    rows = []
    for (const [kind, label] of sections) {
      const matches = filtered.filter((r) => r.priority === kind)
      if (!matches.length) continue
      headings.set(rows.length, `${label} · ${matches.length}`)
      rows.push(...matches)
    }
    // Until the user moves the cursor, late arrivals can become the first
    // priority. Preserve an explicit selection across refreshes, and highlight
    // nothing once it's gone, so Enter can't open the item that took its place.
    cursor = chosen ? rows.findIndex((r) => r.key === chosen) : 0
    const selected = rowAt(rows, cursor)
    const items = rows
    const action = sleeping ? "Restore" : "Snooze"
    const reads = records.snapshot()
    const problem = mode === "sessions" ? undefined : prStatus(reads)
    const modes = [
      ["all", "All"],
      ["sessions", "Sessions only"],
      ["snoozed", "Snoozed"],
    ]
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
      ui.row({ w: "full", gap: 4, px: 8, pt: 4, wrap: true }, [
        ...modes.map(([id, title]) =>
          choiceChip(
            "loom-inbox-" + id,
            title,
            mode === id,
            () => {
              mode = id
              reset()
              editor.Focus()
            },
            { inbox: true },
          ),
        ),
      ]),
      ui.row({ key: "loom-picker-search", w: "full", gap: 4, align: "center" }, [
        ui.field({
          key: "loom-choice-filter",
          editor,
          grow: 1,
          minW: 0,
          clearable: !!filter,
          placeholder: "Search Inbox",
          keys: [
            ...pickerKeys,
            ...sessionKeys(ctx),
            "ArrowUp",
            "ArrowDown",
            "Shift+Enter",
            "mod+.",
            ...(filter ? ["Escape"] : []),
          ],
          onSubmit: () => {
            if (selected) visit(selected)
          },
        }),
      ]),
      ...(problem
        ? [
            prStatusRow(
              problem,
              reads.listing,
              () => {
                void records.readLists(true, true)
                editor.Focus()
              },
              buttons,
            ),
          ]
        : []),
      items.length
        ? noticeList.list({
            key: "loom-choice-list",
            count: items.length,
            w: "full",
            grow: 1,
            minH: 0,
            estimatedRowHeight: 54,
            version: JSON.stringify([generation, version, saved, revision, mode, filter, chosen]),
            scrollToIndex: cursor < 0 ? undefined : cursor,
            rowKey: (i) => "choice-" + noticeKey(items[i]),
            renderRow: (i) => {
              const row = items[i]
              const heading = headings.get(i)
              const key = noticeKey(row)
              return ui.col({ w: "full" }, [
                ...(heading
                  ? [ui.text(heading, { size: 12, color: "text-muted", weight: "semibold", pl: 8, pt: 9, pb: 4 })]
                  : []),
                ui.row({ w: "full", align: "center", gap: 4 }, [
                  ui.frame(
                    {
                      key: "loom-choice-" + key,
                      role: "button",
                      focusable: true,
                      label: row.title,
                      selected: row === selected,
                      h: 46,
                      grow: 1,
                      minW: 0,
                      px: 8,
                      gap: 6,
                      align: "center",
                      direction: "row",
                      radius: 8,
                      hover: "surface-hover",
                      onPress: () => visit(row),
                      onContextMenu: (e) => void menu(row, e),
                    },
                    [
                      ui.box({ w: 16, h: 16, center: true }, [
                        row.priority === "ready"
                          ? ui.icon("check", { size: 14, color: "status-success" })
                          : mark(row.priority === "needs" ? "waiting" : "running"),
                      ]),
                      ui.col({ grow: 1, minW: 0, gap: 2 }, [
                        ui.text(row.title, { size: 13, weight: "medium", truncate: true }),
                        ui.text(row.detail, { size: 12, color: "text-muted", truncate: true, help: row.detail }),
                      ]),
                    ],
                  ),
                  choiceChip("loom-later-" + key, action, false, () => void menu(row, undefined, true), {
                    inbox: true,
                  }),
                ]),
              ])
            },
          })
        : filter || sleeping || !problem
          ? ui.text(filter ? "No matches" : sleeping ? "No snoozed items" : "Nothing needs your attention.", {
              pad: 12,
              size: 13,
              color: "text-muted",
            })
          : ui.box({ grow: 1 }, []),
    ])
  }
  return {
    editor,
    render,
    start,
    clear,
    count: () => read().view.needs.length,
    empty: () => !read().view.visible.length,
    next,
    watch,
  }
}

/** @param {Notice} row */
function noticeKey(row) {
  if (row.kind === "collision") return "overlap-" + row.conflict.directory + "/" + row.conflict.file
  if (row.kind === "session") return row.item.id
  return row.key
}
module.exports = { createInbox }
