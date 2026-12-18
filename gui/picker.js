const ui = require("@opencode/ui")
const { status, mark } = require("./activity")
const { createHistory } = require("./history")
const { createPalette } = require("./palette")
const { pickerKeys } = require("./picker-keys")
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
  /** @param {boolean} inbox */
  function render(inbox) {
    changed.Version()
    const filter = editor.Text().trim().toLowerCase()
    const { groups, pinned } = data.groups()
    const hidden = data.prefs.options().hidden
    const unread = data.unread()
    const folders = groups.filter((g) => g.path && !hidden.has(g.path))
    /** @type {{group:Folder;item?:Item;conflict?:Collision;kind?:NonNullable<ReturnType<typeof status>>;label:string;detail:string;key:string}[]} */
    const choices = []
    if (inbox) {
      const entries = [...pinned, ...folders.flatMap((group) => group.items.map((item) => ({ group, item })))]
      for (const { group, item } of entries) {
        const kind = status(item, unread)
        if (!kind || hidden.has(group.path)) continue
        const detail =
          group.name +
          " · " +
          (kind === "waiting" ? "Needs you" : kind === "unread" ? "Ready" : kind === "error" ? "Failed" : "Running")
        if (filter && !(item.title + " " + detail).toLowerCase().includes(filter)) continue
        choices.push({ group, item, kind, label: item.title, detail, key: item.id })
      }
      const rank = ["waiting", "error", "unread", "running"]
      choices.sort(
        (a, b) =>
          rank.indexOf(a.kind || "") - rank.indexOf(b.kind || "") || (b.item?.updated || 0) - (a.item?.updated || 0),
      )
      for (const conflict of data.agents.conflicts().slice().reverse()) {
        const group = folders.find((g) => g.path === conflict.directory)
        const label = data.agents.title(conflict)
        if (!group || (filter && !(label + " " + group.name).toLowerCase().includes(filter))) continue
        choices.unshift({
          group,
          conflict,
          label,
          detail: group.name + " · Compare edits",
          key: "overlap-" + group.path + "/" + conflict.file,
          kind: "waiting",
        })
      }
    } else
      for (const group of folders) {
        const detail = [data.git.get(group.path)?.branch, group.path].filter(Boolean).join(" · ")
        if (!filter || detail.toLowerCase().includes(filter))
          choices.push({ group, label: group.name, detail, key: group.path })
      }
    count = choices.length
    const canAsk = !inbox && tree.aliases.remembered()
    if (cursor >= count) cursor = 0
    /** @param {number} i @param {boolean} [ask] */
    function pick(i, ask) {
      if (i < 0 || i >= choices.length) return
      const row = choices[i]
      if (row.conflict) tree.compare(row.conflict)
      else if (row.item) tree.select(row, true)
      else tree.draft(row.group, true, ask)
    }
    const selected = cursor
    override = inbox ? undefined : () => pick(selected, true)
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 6 }, [
      ui.field({
        key: "loom-choice-filter",
        editor,
        w: "full",
        clearable: !!filter,
        icon: "magnifying-glass",
        placeholder: inbox ? "Search Inbox" : "Find a folder or branch",
        keys: [
          ...pickerKeys,
          "ArrowUp",
          "ArrowDown",
          ...(filter ? ["Escape"] : []),
          ...(!inbox ? ["alt+Enter", "Shift+Enter"] : []),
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
            version: JSON.stringify([inbox, filter, selected, data.generation(), canAsk]),
            scrollToIndex: selected,
            rowKey: (i) => "choice-" + choices[i].key,
            renderRow: (i) => {
              const { label, detail, group, item, kind, key } = choices[i]
              return ui.frame(
                {
                  key: "loom-choice-" + key,
                  direction: "row",
                  w: "full",
                  h: 49,
                  px: 8,
                  align: "center",
                  gap: 8,
                  radius: 6,
                  role: "button",
                  focusable: true,
                  label,
                  selected: i === selected,
                  hover: "surface-hover",
                  onPress: (e) => pick(i, e.alt),
                  onContextMenu: item
                    ? (e) => void tree.sessionMenu(e, item, group, unread.has(item.id), true)
                    : undefined,
                },
                [
                  kind ? mark(kind) : ui.icon("folder", { size: 16 }),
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
                ],
              )
            },
          })
        : ui.text(filter ? "No matches" : inbox ? "No sessions need attention" : "No local folders", {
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
  const hints = savedValue(Store, "popupHints", { uses: 0 })
  const palette = createPalette(ctx, data, tree, prs, (tab, query) => {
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
    ["active", choices.editor],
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
    if (id === "all") palette.start()
    changed.Fire()
    focus = task.delay(0.05, () => {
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
      return ui.frame(
        {
          w: "full",
          h: "full",
          gap: 8,
          pad: 10,
          keys: pickerKeys,
          onKey: ({ keyName }) => {
            if (keyName) shortcut(keyName)
          },
        },
        [
          ui.row({ w: "full", gap: 2, align: "center" }, [
            ...showing.map(({ id, label }) =>
              ui.button({
                text: label,
                key: id === "all" ? "loom-all" : "loom-popup-" + id,
                size: "small",
                variant: selected === id ? "neutral" : "ghost",
                pressed: selected === id,
                onPress: () => choose(id),
              }),
            ),
            ui.iconButton({
              key: "loom-tabs",
              icon: "settings-gear",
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
                    icon: selected === "all" ? "clock" : "magnifying-glass",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: toggleHistory,
                  }),
                ]
              : []),
            ...(selected === "prs" && Sessions.Routed()
              ? [
                  ui.button({
                    key: "loom-panel-open",
                    text: "Open in panel",
                    variant: "ghost-muted",
                    size: "small",
                    onPress: prs.openPanel,
                  }),
                ]
              : []),
          ]),
          selected === "all"
            ? ui.col({ grow: 1, minH: 0, w: "full" }, [
                tree.popup.Text().trim() ? palette.render() : tree.render(true, "full"),
              ])
            : selected === "prs"
              ? prs.render()
              : selected === "messages"
                ? history.render()
                : choices.render(selected === "active"),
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
module.exports = { installPicker }
