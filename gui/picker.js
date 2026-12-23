const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { createInbox } = require("./inbox")
const { createHistory } = require("./history")
const { createPalette } = require("./palette")
const { pickerKeys, rowAt, rowCursor, sessionKeys, registerSessions } = require("./picker-keys")
const { savedValue } = require("./stores")
const { pickerTab, pickerFooter, historyButton, emptyResults } = require("./picker-controls")
const { recentFolders, folderChoices, choiceRow } = require("./picker-folders")
const { addSetting } = require("./settings-page")

const tabs = [
  { id: "all", label: "All" },
  { id: "active", label: "Inbox" },
  { id: "new", label: "New" },
  { id: "prs", label: "PRs" },
  { id: "messages", label: "History" },
]

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree @param {ReturnType<typeof import("./pr-reader").installReader>} reader */
function createChoices(ctx, data, tree, reader) {
  const folders = scrollFades(ctx, "surface-1")
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  const cursor = rowCursor(() => ctx.services.System.Now())
  /** @type {ReturnType<typeof folderChoices>} */
  let choices = []
  /** @type {{model:Groups,folders:ReturnType<typeof recentFolders>}|undefined} */
  let cache
  editor.Changed.Connect(() => {
    cursor.reset()
    choices = []
  })
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") return editor.SetText("")
    const row = rowAt(choices, cursor.at())
    if (key === "mod+." && row) return void tree.folderMenu(row.group, true)
    if (key !== "ArrowUp" && key !== "ArrowDown") return
    if (!choices.length) return
    cursor.move(
      key,
      choices.map((choice) => choice.key),
    )
    changed.Fire()
  })
  function render() {
    changed.Version()
    const filter = editor.Text().trim().toLowerCase()
    const model = data.groups()
    if (cache?.model !== model) cache = { model, folders: recentFolders(model, data) }
    const rows = folderChoices(cache.folders, data, filter)
    choices = rows
    const now = ctx.services.System.Now()
    const count = rows.length
    const canAsk = tree.aliases.canAsk("popup")
    cursor.place(rows.map((row) => row.key))
    /** @param {number} i @param {boolean} [ask] */
    function pick(i, ask) {
      if (!rows[i] || rows[i].key !== choices[i]?.key) return
      const row = rows[i]
      tree.draft(row.group, true, ask)
    }
    const selected = cursor.at()
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
      ui.row({ key: "loom-picker-search", w: "full" }, [
        ui.field({
          key: "loom-choice-filter",
          editor,
          w: "full",
          clearable: !!filter,
          placeholder: "Search folders",
          keys: [
            ...pickerKeys,
            ...sessionKeys(ctx),
            "ArrowUp",
            "ArrowDown",
            ...(filter ? ["Escape"] : []),
            "alt+Enter",
            "Shift+Enter",
            "mod+.",
          ],
          onSubmit: (e) => {
            if (!cursor.unseen()) pick(selected, e.alt)
          },
        }),
      ]),
      rows.length
        ? folders.list({
            key: "loom-choice-list",
            count,
            grow: 1,
            minH: 0,
            w: "full",
            estimatedRowHeight: 36,
            version: JSON.stringify([filter, selected, data.generation(), canAsk]),
            scrollToIndex: selected < 0 ? undefined : selected,
            rowKey: (i) => "choice-" + rows[i].key,
            renderRow: (i) =>
              choiceRow(
                rows[i],
                data,
                reader,
                now,
                i === selected,
                canAsk,
                (ask) => pick(i, ask),
                (e) => void tree.folderMenu(rows[i].group, true, e),
              ),
          })
        : emptyResults(folders, filter ? "No matches" : "No local folders"),
    ])
  }
  return {
    editor,
    render,
    ask: () => {
      const row = rowAt(choices, cursor.at())
      if (row && !cursor.unseen()) tree.draft(row.group, true, true)
    },
    first: cursor.reset,
    reset: () => {
      cursor.reset()
      choices = []
      cache = undefined
      editor.SetText("")
    },
  }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree @param {ReturnType<typeof import("./prs").installPrs>} prs */
function installPicker(ctx, data, tree, prs) {
  const { Store, Dialog, Menu } = ctx.services
  const changed = ctx.CreateSignal()
  const initial = savedValue(Store, "popupTab", { open: "last" })
  const last = savedValue(Store, "popupLast", { tab: "all" })
  /** @type {StoreValue<{hidden:string[]}>} */
  const visibility = savedValue(Store, "popupTabVisibility", { hidden: [] })
  const choices = createChoices(ctx, data, tree, prs.reader)
  const history = createHistory(ctx, data, tree)
  const inbox = createInbox(ctx, data, tree, prs, () => (Dialog.IsOpen("switcher") ? choose("active") : open("active")))
  const hints = savedValue(Store, "popupHints", { uses: 0 })
  const palette = createPalette(ctx, data, tree, prs, inbox.next, (tab, query) => {
    if (tab === "all") tree.popup.SetText("")
    if (tab === "messages") {
      history.reset()
      history.editor.SetText(query || "")
    }
    choose(tab)
  })
  let usedKeys = false
  let showHints = false
  let selected = "all"
  // The 2.5 fit dialog centered a min(70vh, 640px) body. Only the
  // overlay reports the whole window, including the optional tab bar.
  let height = 560
  ctx.AddSlot({
    id: "picker-size",
    at: "window.overlay",
    render: (_, bounds) => {
      // The one view that is always drawn, so a snooze can end while Sessions is closed.
      inbox.watch()
      if (!bounds.height || !Number.isFinite(bounds.height)) return null
      const next = Math.min(640, Math.round(bounds.height * 0.7))
      if (height !== next) {
        height = next
        if (Dialog.IsOpen("switcher")) changed.Fire()
      }
      return null
    },
  })
  /** @type {TaskHandle|undefined} */
  let focus
  /** @type {TaskHandle|undefined} */
  let restore
  const editors = new Map([
    ["all", tree.popup],
    ["active", inbox.editor],
    ["new", choices.editor],
    ["messages", history.editor],
    ["prs", prs.picker.editor],
  ])
  const release = keepKeyboard(ctx, data, changed, editors, () => selected)
  function visible() {
    const shown = tabs.filter((tab) => !visibility.Get().hidden.includes(tab.id))
    return shown.length ? shown : tabs.slice(0, 1)
  }
  function close() {
    focus?.cancel()
    release()
    history.stop()
    palette.stop()
    prs.picker.show(false)
  }
  // An editor submission can navigate away without firing onDismiss. Count
  // the first keyboard interaction once and keep this opening's hints stable.
  function usedKeyboard() {
    if (usedKeys || !Dialog.IsOpen("switcher")) return
    usedKeys = true
    const uses = hints.Get().uses
    if (uses < 3) hints.Set({ uses: uses + 1 })
  }
  /** @param {string} id */
  function choose(id) {
    close()
    // Dismissing the alias step or a group's editor comes back to the same tab, and to the row picked there.
    if (id !== selected) for (const list of [choices, inbox]) list.first()
    selected = id
    if (!visibility.Get().hidden.includes(id)) last.Set({ tab: id })
    if (id === "prs") prs.picker.show(true)
    if (id === "messages") history.start()
    if (id === "active") inbox.start()
    if (id === "all") palette.start()
    changed.Fire()
    // Mount the new editor before the next rapid Tab (50 ms in Desktop's replay).
    focus = task.delay(0.01, () => {
      if (Dialog.IsOpen("switcher")) editors.get(id)?.Focus()
    })
  }
  /** @param {string} [id] @param {string} [text] */
  function open(id, text = "") {
    if (ctx.services.Composer.Composing() || (Dialog.AnyOpen() && !Dialog.IsOpen("switcher"))) return
    if (Dialog.IsOpen("switcher") && !id) {
      close()
      return Dialog.Close()
    }
    const start = initial.Get().open
    const wanted = start === "last" ? last.Get().tab : start === "active" && inbox.empty() ? "all" : start
    const shown = visible()
    usedKeys = false
    showHints = hints.Get().uses < 3
    // Each tab owns its search for the lifetime of this opening.
    choices.reset()
    inbox.clear()
    tree.popup.SetText(id === "messages" ? "" : text)
    prs.picker.editor.SetText("")
    history.reset()
    if (id === "messages") history.editor.SetText(text || tree.search.Text())
    if (!Dialog.IsOpen("switcher")) tree.resetPopup()
    Dialog.Open("switcher")
    choose(id || (shown.some((t) => t.id === wanted) ? wanted : shown[0].id))
    prs.records.opened()
    data.discover()
  }
  function comeBack() {
    restore?.cancel()
    restore = task.delay(0.05, () => {
      restore = undefined
      if (Dialog.AnyOpen()) return
      Dialog.Open("switcher")
      choose(selected)
    })
  }
  tree.aliases.cancelled.Connect(comeBack)
  tree.groupReturned.Connect(comeBack)
  ctx.Disposing.Connect(() => restore?.cancel())
  tree.search.KeyPressed.Connect((key) => {
    if (key === "alt+Enter") open("messages")
  })
  function toggleHistory() {
    if (selected === "all") {
      history.editor.SetText(tree.popup.Text())
      choose("messages")
    } else if (selected === "messages") {
      tree.popup.SetText(history.editor.Text())
      choose("all")
    }
  }
  async function customize() {
    const shown = visible()
    const id = await Menu.OpenAsync({
      anchorKey: "loom-tabs",
      items: tabs.map((t) => ({
        id: t.id,
        title: t.label,
        checked: shown.some((s) => s.id === t.id),
        enabled: shown.length > 1 || shown[0].id !== t.id,
      })),
    })
    if (!id) return
    const hidden = new Set(visibility.Get().hidden)
    if (hidden.has(id)) hidden.delete(id)
    else hidden.add(id)
    visibility.Set({ hidden: Array.from(hidden) })
    if (hidden.has(selected)) choose(visible()[0].id)
    changed.Fire()
  }
  /** @param {string} keyName */
  function shortcut(keyName) {
    if (!Dialog.IsOpen("switcher")) return
    usedKeyboard()
    if (keyName === "mod+w") {
      // Closing programmatically bypasses the dialog's dismissal callback.
      close()
      return Dialog.Close()
    }
    // Rune 1.22's field key parser accepts modifier chords but skips F6.
    if (keyName === "mod+Shift+.") return void customize()
    if (keyName === "alt+Enter" && (selected === "messages" || selected === "all")) return toggleHistory()
    if (keyName === "mod+f") {
      const editor = editors.get(selected)
      editor?.Focus()
      editor?.SelectAll()
      return
    }
    if ((keyName === "alt+Enter" || keyName === "Shift+Enter") && selected === "new") return choices.ask()
    if (/^mod\+[1-5]$/.test(keyName)) {
      const tab = tabs.at(Number(keyName.slice(4)) - 1)
      if (tab) choose(tab.id)
      return
    }
    if (keyName !== "Tab" && keyName !== "Shift+Tab") return
    const shown = visible()
    const i = shown.findIndex((tab) => tab.id === selected)
    const reverse = keyName === "Shift+Tab"
    const from = i < 0 && reverse ? 0 : i
    choose(shown[(from + (reverse ? -1 : 1) + shown.length) % shown.length].id)
  }
  registerSessions(
    ctx,
    tree.search,
    editors,
    () => selected,
    () => open(),
  )
  for (const editor of new Set(editors.values())) {
    editor.KeyPressed.Connect(shortcut)
    editor.Submitted.Connect(usedKeyboard)
  }
  addSetting(ctx, {
    id: "popup-tab",
    title: "Open Sessions on",
    render: () =>
      ui.select({
        label: "Open Sessions on",
        value: initial.Get().open,
        options: [
          { value: "last", label: "Last tab" },
          { value: "all", label: "All" },
          { value: "active", label: "Inbox, when there are items" },
        ],
        onChange: ({ value }) => {
          if (value) initial.Set({ open: value })
        },
      }),
  })
  addCommands(ctx, open)
  ctx.AddDialog({
    id: "switcher",
    title: "Sessions",
    size: "normal",
    radius: 12,
    hideScrollbar: true,
    onDismiss: close,
    render: () => {
      changed.Version()
      const showing = tabs.filter((t) => t.id === selected || visible().includes(t))
      if (selected !== "all" || tree.popup.Text().trim()) tree.resetPopup()
      const needs = showing.some((t) => t.id === "active") ? inbox.count() : 0
      return ui.frame(
        {
          w: "full",
          h: height,
          gap: 6,
          pt: 12,
          px: 6,
          pb: 8,
          keys: pickerKeys,
          onKey: ({ keyName }) => {
            if (keyName) shortcut(keyName)
          },
        },
        [
          ui.row({ w: "full", gap: 4, mb: 2, align: "center", wrap: true }, [
            ...showing.map(({ id, label }) =>
              pickerTab(id, label, id === "active" ? needs : 0, selected === id, () => choose(id)),
            ),
            ui.row({ grow: 1, shrink: false, gap: 3, pr: 8, justify: "end", align: "center" }, [
              ui.iconButton({
                key: "loom-keyboard",
                icon: "opencode-worktree-sidebar:loom-keyboard",
                label: "Keyboard shortcuts",
                help: [
                  "⇥ Switch tabs · ⌘1–5 Jump to tab",
                  "⌘F Focus search · ⌘⇧. Visible tabs",
                  "↑↓ Move · ↵ Open · ⌘. Actions",
                  selected === "messages" && "→ Preview · ← Back · ⌥P Change project",
                  (selected === "messages" || selected === "all") && "⌥↵ Switch between titles and history",
                  selected === "prs" && "← → Switch PR list with an empty search",
                  selected === "new" && tree.aliases.canAsk("popup") && "⌥↵ Choose alias",
                  "⌘W Close",
                ]
                  .filter(Boolean)
                  .join("\n"),
                size: "small",
                variant: "ghost-muted",
                onPress: () => {
                  showHints = !showHints
                  changed.Fire()
                },
              }),
              ui.iconButton({
                key: "loom-tabs",
                icon: "eye",
                label: "Visible tabs",
                help: "Visible tabs · Mod+Shift+.",
                size: "small",
                variant: "ghost-muted",
                onPress: () => void customize(),
              }),
              closeButton(() => shortcut("mod+w")),
            ]),
          ]),
          selected === "all"
            ? ui.col({ grow: 1, minH: 0, w: "full" }, [
                tree.popup.Text().trim()
                  ? palette.render(historyButton(false, toggleHistory))
                  : tree.render(true, "full", historyButton(false, toggleHistory)),
              ])
            : selected === "prs"
              ? prs.picker.render()
              : selected === "messages"
                ? history.render(historyButton(true, toggleHistory))
                : selected === "active"
                  ? inbox.render()
                  : choices.render(),
          ...(showHints
            ? [
                pickerFooter(
                  selected,
                  () => {
                    showHints = false
                    hints.Set({ uses: 3 })
                    changed.Fire()
                  },
                  tree.aliases.canAsk("popup"),
                ),
              ]
            : []),
        ],
      )
    },
  })
  ctx.Disposing.Connect(close)
  return open
}
/** @param {WindowContext} ctx @param {(id:string,text?:string)=>void} open */
function addCommands(ctx, open) {
  ctx.AddCommand({ id: "search-messages", title: "Loom: Search history", run: () => open("messages") })
  ctx.AddCommand({ id: "loom-search", title: "Search Loom", run: () => open("all") })
  ctx.AddCommand({ id: "loom-commands", title: "Loom commands", run: () => open("all", "> ") })
  ctx.AddCommand({ id: "inbox", title: "Loom: Inbox", bind: "mod+alt+i", editable: true, run: () => open("active") })
}
/** Closing a draft or unpinning in Sessions removes the pressed button, and Desktop can drop the keyboard more than once
 * while the row leaves. Gives it back to the search until that settles. Returns a cancel for when Sessions closes or
 * opens something above itself: Desktop still calls it open under a prompt.
 * @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<WindowContext["CreateSignal"]>} changed @param {Map<string,Editor>} editors @param {()=>string} selected */
function keepKeyboard(ctx, data, changed, editors, selected) {
  const { Dialog, Tabs } = ctx.services
  /** @type {TaskHandle|undefined} */
  let timer
  function check(tries = 10) {
    timer = task.delay(0.05, () => {
      const editor = editors.get(selected())
      if (!editor || !Dialog.IsOpen("switcher")) return
      if (!editor.Focused()) {
        editor.Focus()
        changed.Fire()
      }
      if (tries > 1) check(tries - 1)
    })
  }
  for (const editor of editors.values())
    editor.KeyPressed.Connect((key) => {
      // These open a row's menu, and Move or Fork from there.
      if (key === "mod+." || key === "Shift+Enter") timer?.cancel()
    })
  // Another window can unpin, and Loom closes old session tabs by itself. While Sessions is open in the window in use,
  // only a press in it closes a draft or unpins.
  let inUse = true
  ctx.FocusChanged.Connect((focused) => {
    inUse = focused
    if (!focused) timer?.cancel()
  })
  /** @param {()=>string[]} list */
  function watch(list) {
    let before = list()
    return () => {
      const now = new Set(list())
      const left = before.some((id) => !now.has(id))
      before = [...now]
      if (!left || !inUse || !Dialog.IsOpen("switcher")) return
      timer?.cancel()
      check()
    }
  }
  Tabs.Changed.Connect(
    watch(() => Tabs.List().flatMap((tab) => (tab.kind === "draft" && tab.server === "local" ? [tab.id] : []))),
  )
  data.pins.Changed.Connect(
    watch(() => {
      const { local, global } = data.pins.Get()
      return [...local, ...global]
    }),
  )
  return () => timer?.cancel()
}
/** @param {()=>void} onPress */
function closeButton(onPress) {
  return ui.iconButton({
    key: "loom-picker-close",
    icon: "close-small",
    label: "Close",
    size: "small",
    variant: "ghost-muted",
    onPress,
  })
}
module.exports = { installPicker }
