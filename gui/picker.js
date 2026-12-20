const ui = require("@opencode/ui")
const { createInbox } = require("./inbox")
const { createHistory } = require("./history")
const { createPalette } = require("./palette")
const { pickerKeys, sessionKeys, registerSessions } = require("./picker-keys")
const { savedValue } = require("./stores")
const { pickerTab, pickerFooter, historyButton } = require("./picker-controls")
const { folderChoices, choiceRow } = require("./picker-folders")

const tabs = [
  { id: "all", label: "All" },
  { id: "active", label: "Inbox" },
  { id: "new", label: "New" },
  { id: "prs", label: "PRs" },
  { id: "messages", label: "History" },
]

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree @param {ReturnType<typeof import("./pr-reader").installReader>} reader */
function createChoices(ctx, data, tree, reader) {
  const editor = ctx.CreateEditor()
  const changed = ctx.CreateSignal()
  let cursor = 0
  let count = 0
  editor.Changed.Connect(() => {
    cursor = 0
  })
  /** @type {(()=>void)|undefined} */
  let override
  editor.KeyPressed.Connect((key) => {
    if (key === "Escape") return editor.SetText("")
    if (key !== "ArrowUp" && key !== "ArrowDown") return
    if (count) cursor = (cursor + (key === "ArrowUp" ? -1 : 1) + count) % count
    changed.Fire()
  })
  function render() {
    changed.Version()
    const filter = editor.Text().trim().toLowerCase()
    const choices = folderChoices(data.groups(), data, filter)
    const now = ctx.services.System.Now()
    count = choices.length
    const canAsk = tree.aliases.remembered()
    if (cursor >= count) cursor = 0
    /** @param {number} i @param {boolean} [ask] */
    function pick(i, ask) {
      if (i < 0 || i >= choices.length) return
      const row = choices[i]
      tree.draft(row.group, true, ask)
    }
    const selected = cursor
    override = () => pick(selected, true)
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
      ui.field({
        key: "loom-choice-filter",
        editor,
        w: "full",
        clearable: !!filter,
        placeholder: "Find a folder or branch",
        keys: [
          ...pickerKeys,
          ...sessionKeys(ctx),
          "ArrowUp",
          "ArrowDown",
          ...(filter ? ["Escape"] : []),
          "alt+Enter",
          "Shift+Enter",
        ],
        onSubmit: (e) => pick(selected, e.alt),
      }),
      choices.length
        ? ui.virtualList({
            key: "loom-choice-list",
            count,
            grow: 1,
            minH: 0,
            w: "full",
            estimatedRowHeight: 36,
            version: JSON.stringify([filter, selected, data.generation(), canAsk]),
            scrollToIndex: selected,
            rowKey: (i) => "choice-" + choices[i].key,
            renderRow: (i) => choiceRow(choices[i], data, reader, now, i === selected, canAsk, (ask) => pick(i, ask)),
          })
        : ui.text(filter ? "No matches" : "No local folders", {
            pad: 10,
            color: "text-muted",
          }),
    ])
  }
  return {
    editor,
    render,
    ask: () => override?.(),
    reset: () => {
      cursor = 0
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
  const inbox = createInbox(ctx, data, tree, prs.records, () =>
    Dialog.IsOpen("switcher") ? choose("active") : open("active"),
  )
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
  /** @type {TaskHandle|undefined} */
  let focus
  const editors = new Map([
    ["all", tree.popup],
    ["active", inbox.editor],
    ["new", choices.editor],
    ["messages", history.editor],
    ["prs", prs.editor],
  ])
  function visible() {
    const shown = tabs.filter((tab) => !visibility.Get().hidden.includes(tab.id))
    return shown.length ? shown : tabs.slice(0, 1)
  }
  function close() {
    focus?.cancel()
    history.stop()
    palette.stop()
    prs.show(false)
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
    selected = id
    choices.reset()
    if (!visibility.Get().hidden.includes(id)) last.Set({ tab: id })
    if (id === "prs") prs.show(true)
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
    const wanted = initial.Get().open === "last" ? last.Get().tab : initial.Get().open
    const shown = visible()
    usedKeys = false
    showHints = hints.Get().uses < 3
    tree.popup.SetText(id === "messages" ? "" : text)
    prs.editor.SetText("")
    history.reset()
    if (id === "messages") history.editor.SetText(text || tree.search.Text())
    Dialog.Open("switcher")
    choose(id || (shown.some((t) => t.id === wanted) ? wanted : shown[0].id))
    data.discover()
  }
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
  ctx.AddSetting({
    id: "popup-tab",
    title: "Open Sessions on",
    render: () =>
      ui.select({
        label: "Open Sessions on",
        value: initial.Get().open,
        options: [
          { value: "last", label: "Last tab" },
          { value: "all", label: "All" },
          { value: "active", label: "Inbox" },
        ],
        onChange: ({ value }) => {
          if (value) initial.Set({ open: value })
        },
      }),
  })
  ctx.AddCommand({ id: "search-messages", title: "Loom: Search history", run: () => open("messages") })
  ctx.AddCommand({ id: "loom-search", title: "Search Loom", run: () => open("all") })
  ctx.AddCommand({ id: "loom-commands", title: "Loom commands", run: () => open("all", "> ") })
  ctx.AddCommand({ id: "inbox", title: "Loom: Inbox", bind: "mod+alt+i", editable: true, run: () => open("active") })
  ctx.AddDialog({
    id: "switcher",
    title: "Sessions",
    size: "large",
    onDismiss: close,
    render: () => {
      changed.Version()
      const showing = tabs.filter((t) => t.id === selected || visible().includes(t))
      const needs = showing.some((t) => t.id === "active") ? inbox.count() : 0
      return ui.frame(
        {
          w: "full",
          h: "full",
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
          ui.row({ w: "full", gap: 4, align: "center", wrap: true }, [
            ...showing.map(({ id, label }) =>
              pickerTab(id, label, id === "active" ? needs : 0, selected === id, () => choose(id)),
            ),
            ui.box({ grow: 1 }, []),
            ui.iconButton({
              key: "loom-keyboard",
              icon: "opencode-worktree-sidebar:loom-keyboard",
              label: "Keyboard shortcuts",
              help: "⇥ Switch tabs · ⌘1–5 Jump to tab\n⌘F Focus search · ⌘⇧. Visible tabs\n⌥↵ Switch between titles and history\n⌘W Close",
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
          selected === "all"
            ? ui.col({ grow: 1, minH: 0, w: "full" }, [
                tree.popup.Text().trim()
                  ? palette.render(historyButton(false, toggleHistory))
                  : tree.render(true, "full", historyButton(false, toggleHistory)),
              ])
            : selected === "prs"
              ? prs.render()
              : selected === "messages"
                ? history.render(historyButton(true, toggleHistory))
                : selected === "active"
                  ? inbox.render()
                  : choices.render(),
          ...(showHints
            ? [
                pickerFooter(selected, () => {
                  showHints = false
                  hints.Set({ uses: 3 })
                  changed.Fire()
                }),
              ]
            : []),
        ],
      )
    },
  })
  ctx.Disposing.Connect(close)
  return open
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
