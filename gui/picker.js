const ui = require("@opencode/ui")
const { createInbox } = require("./inbox")
const { createHistory } = require("./history")
const { createPalette } = require("./palette")
const { pickerKeys, sessionKeys, registerSessions } = require("./picker-keys")
const { savedValue } = require("./stores")

const tabs = [
  { id: "all", label: "All" },
  { id: "active", label: "Inbox" },
  { id: "new", label: "New" },
  { id: "prs", label: "PRs" },
  { id: "messages", label: "History" },
]

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree */
function createChoices(ctx, data, tree) {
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
    const { groups } = data.groups()
    const hidden = data.prefs.options().hidden
    const folders = groups.filter((g) => g.path && !hidden.has(g.path))
    /** @type {{group:Folder;label:string;detail:string;key:string}[]} */
    const choices = []
    for (const group of folders) {
      const detail = [data.git.get(group.path)?.branch, group.path].filter(Boolean).join(" · ")
      if (!filter || detail.toLowerCase().includes(filter))
        choices.push({ group, label: group.name, detail, key: group.path })
    }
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
        icon: "magnifying-glass",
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
            estimatedRowHeight: 49,
            version: JSON.stringify([filter, selected, data.generation(), canAsk]),
            scrollToIndex: selected,
            rowKey: (i) => "choice-" + choices[i].key,
            renderRow: (i) => {
              const { label, detail, group, key } = choices[i]
              return ui.frame(
                {
                  key: "loom-choice-" + key,
                  direction: "row",
                  w: "full",
                  h: 49,
                  px: 8,
                  align: "center",
                  gap: 6,
                  radius: 8,
                  role: "button",
                  focusable: true,
                  label,
                  selected: i === selected,
                  hoverGroup: true,
                  hover: "surface-hover",
                  onPress: (e) => pick(i, e.alt),
                },
                [
                  ui.icon("folder", { size: 14, color: "icon-base" }),
                  ui.col({ grow: 1, minW: 0, gap: 3 }, [
                    ui.text(label, { size: 14, weight: "medium", truncate: true }),
                    ui.text(detail, { size: 12, truncate: true, color: "text-muted", help: detail }),
                  ]),
                  ...(canAsk
                    ? [
                        ui.button({
                          key: "loom-ask-" + group.path,
                          text: "Choose alias",
                          size: "small",
                          variant: "ghost-muted",
                          onPress: () => pick(i, true),
                        }),
                      ]
                    : []),
                  ui.icon("plus", { size: 14, color: "icon-base", revealOnHover: i !== selected }),
                ],
              )
            },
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
  const { Store, Dialog, Menu, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const initial = savedValue(Store, "popupTab", { open: "last" })
  const last = savedValue(Store, "popupLast", { tab: "all" })
  /** @type {StoreValue<{hidden:string[]}>} */
  const visibility = savedValue(Store, "popupTabVisibility", { hidden: [] })
  const choices = createChoices(ctx, data, tree)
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
          ui.row({ w: "full", gap: 2, align: "center", wrap: true }, [
            ...showing.map(({ id, label }) =>
              ui.button({
                text: id === "active" && needs ? `${label} · ${needs}` : label,
                key: id === "all" ? "loom-all" : "loom-popup-" + id,
                size: "small",
                variant: selected === id ? "neutral" : "ghost",
                pressed: selected === id,
                onPress: () => choose(id),
              }),
            ),
            ui.box({ grow: 1 }, []),
            ui.iconButton({
              key: "loom-keyboard",
              icon: "opencode-worktree-sidebar:loom-keyboard",
              label: "Keyboard shortcuts",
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
            ...(selected === "all" || selected === "messages"
              ? [
                  ui.iconButton({
                    key: "loom-history-toggle",
                    label: selected === "all" ? "Search in history" : "Search titles",
                    help: (selected === "all" ? "Search in history" : "Search titles") + " · Alt+Enter",
                    icon: selected === "all" ? "opencode-worktree-sidebar:loom-text-search" : "magnifying-glass",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: toggleHistory,
                  }),
                ]
              : []),
            ...(selected === "prs" && Sessions.Routed()
              ? [
                  ui.iconButton({
                    key: "loom-panel-open",
                    label: "Open in panel",
                    icon: "opencode-worktree-sidebar:loom-expand-h",
                    variant: "ghost-muted",
                    size: "small",
                    onPress: prs.openPanel,
                  }),
                ]
              : []),
            closeButton(() => shortcut("mod+w")),
          ]),
          selected === "all"
            ? ui.col({ grow: 1, minH: 0, w: "full" }, [
                tree.popup.Text().trim() ? palette.render() : tree.render(true, "full"),
              ])
            : selected === "prs"
              ? prs.render()
              : selected === "messages"
                ? history.render()
                : selected === "active"
                  ? inbox.render()
                  : choices.render(),
          ...(showHints
            ? [
                ui.row({ w: "full", align: "center", gap: 4 }, [
                  ui.text(
                    "Tab  Switch tabs   ·   ↑ ↓  Move   ·   Enter  Open" +
                      (selected === "all"
                        ? "   ·   >  Commands"
                        : selected === "new"
                          ? "   ·   Shift+Enter  Choose alias"
                          : ""),
                    { size: 12, color: "text-muted", grow: 1, minW: 0, truncate: true },
                  ),
                  ui.button({
                    key: "loom-hide-hints",
                    text: "Hide",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: () => {
                      showHints = false
                      hints.Set({ uses: 3 })
                      changed.Fire()
                    },
                  }),
                ]),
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
