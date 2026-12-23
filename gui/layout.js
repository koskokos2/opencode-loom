const ui = require("@opencode/ui")
const { installSidebarFilter } = require("./sidebar-filter")
const { addSetting } = require("./settings-page")

const fitHeight = 430
// Search, activity strip, a complete folder row and the coexistence label.
const minimumTreeHeight = 125

// Desktop measures sidebar.section before its shrinkable native list.
/** @param {WindowContext} ctx @param {TreeView} tree @param {TreeData} data @param {()=>void} openPanel @param {(id?:string)=>void} open */
function installLayout(ctx, tree, data, openPanel, open) {
  const { Store, App, Layout, Menu, Commands, Sessions, Tabs, Composer, Dialog } = ctx.services
  const layout = Store.Value("sidebar-layout", "sessions")
  const changed = ctx.CreateSignal()
  let height = 0
  const searchRequest = ctx.CreateSignal()
  let renderedRequest = -1
  /** @type {TaskHandle|undefined} */
  let searchFocus
  /** @type {TaskHandle|undefined} */
  let refocus
  ctx.Disposing.Connect(() => {
    searchFocus?.cancel()
    refocus?.cancel()
  })
  const wantsFit = () => layout.Get() === "side" || layout.Get() === "sessions"
  const fit = () => height >= fitHeight && wantsFit()
  let short = false
  /** @param {string} value */
  const set = (value) => {
    // The dock is a separate slot with its own list.
    if ((value === "right") !== (layout.Get() === "right")) tree.detach()
    layout.Set(value)
    changed.Fire()
  }
  const restore = () => set(layout.Get() === "native" ? "sessions" : "native")
  const dock = () => set(layout.Get() === "right" ? "native" : "right")
  const modes = [
    { id: "sessions", title: "Fit Sidebar" },
    { id: "side", title: "Fit side tabs" },
    { id: "split", title: "Keep OpenCode list below" },
    { id: "right", title: "Dock on right" },
    { id: "native", title: "Show OpenCode list" },
  ]
  addSetting(ctx, {
    id: "left-mode",
    title: "Worktree sidebar",
    description:
      "Match Fit Sidebar or Fit side tabs to Desktop navigation. Keep the OpenCode list for other plugin footers and screen readers.",
    keywords: "Loom worktrees restore navigation",
    render: () =>
      ui.select({
        key: "loom-layout",
        label: "Worktree sidebar",
        value: layout.Get(),
        options: modes.map((mode) => ({ value: mode.id, label: mode.title })),
        onChange: (event) => {
          const mode = modes.find((entry) => entry.id === event.value)
          if (mode) set(mode.id)
        },
      }),
  })
  const searchSessions = { id: "search", title: "Search sessions", command: "sessions" }
  const commands = [
    { id: "new", title: "New session", command: "session.new" },
    searchSessions,
    { id: "automations", title: "Automations", command: "automations.open" },
    { id: "settings", title: "Settings", command: "settings" },
  ]
  /** @param {typeof commands[number]} action */
  function navigate(action) {
    if (!Commands.Run(action.command)) ctx.services.Toast.Error(action.title + " is unavailable.")
  }
  /** @param {UiEvent} [event] */
  async function options(event) {
    /** @type {MenuEntry[]} */
    const items = []
    if (fit() && layout.Get() === "sessions") {
      for (const { id, title } of commands) items.push({ id, title })
      items.push({ kind: "separator" })
    }
    items.push(
      { id: "switcher", title: "Loom: Sessions", keybind: ctx.id + ".toggle" },
      { id: "history", title: "Search history" },
    )
    if (layout.Get() !== "native") {
      const { only } = data.prefs.sidebar()
      items.push(
        { id: "searches", title: "Recent searches" },
        {
          id: "activity",
          title: "Filter by activity",
          children: ["waiting", "error", "running", "unread"].map((kind) => ({
            id: kind,
            title: "Only " + (kind === "error" ? "failed" : kind),
            checked: only === kind,
          })),
        },
      )
    }
    if (Sessions.Routed()?.serverId === "local") items.push({ id: "session", title: "Session actions" })
    if (Sessions.Routed()) items.push({ id: "prs", title: "Pull requests" })
    if (Sessions.Routed()?.serverId === "local") items.push({ id: "changes", title: "Git changes" })
    items.push({ id: "aliases", title: "Model aliases" })
    const hidden = data.prefs.options().hidden.size
    if (hidden) items.push({ id: "hidden", title: "Hidden folders", detail: String(hidden) })
    items.push({ id: "refresh", title: "Refresh Git status" }, { kind: "separator" })
    for (const mode of modes) items.push({ ...mode, checked: layout.Get() === mode.id })
    const choice = await Menu.OpenAsync({
      anchorKey: layout.Get() === "native" ? "loom-show" : "loom-filter-options",
      items,
    })
    const action = commands.find((c) => c.id === choice)
    if (action) navigate(action)
    if (choice === "switcher") open()
    if (choice === "history") open("messages")
    if (choice === "searches") tree.recentSearches()
    if (choice === "waiting" || choice === "error" || choice === "running" || choice === "unread")
      data.prefs.narrow(choice)
    if (choice === "prs") openPanel()
    if (choice === "changes" && Sessions.Routed()?.serverId === "local") Layout.OpenPanel("changes")
    if (choice === "aliases") tree.aliases.show()
    if (choice === "session") tree.currentMenu(event)
    if (choice === "hidden") await data.prefs.restore(layout.Get() !== "native")
    if (choice === "refresh") await data.refresh()
    if (choice && modes.some((m) => m.id === choice)) set(choice)
  }
  const filters = installSidebarFilter(ctx, data, () => void options())

  // A displaced native list still participates in Tab traversal.
  /** @param {boolean} forward */
  function guard(forward) {
    const editor = ctx.CreateEditor()
    /** @type {TaskHandle|undefined} */
    let handoff
    ctx.Disposing.Connect(() => handoff?.cancel())
    // Read-only bare fields are skipped by Tab. Clear any input
    // delivered in the same frame as the focus handoff.
    editor.Changed.Connect(() => {
      if (editor.Text()) editor.SetText("")
    })
    editor.FocusChanged.Connect((focused) => {
      handoff?.cancel()
      if (!focused || !fit()) return
      if (!forward) Layout.Focus("loom-filter-options")
      else if (!Sessions.Routed() && Tabs.List().some((t) => t.kind === "draft" && t.active)) Composer.Focus()
      else Layout.Focus("main-content")
      // Focus() doesn't report a missing target. Keep the guard active until
      // Desktop commits focus, so a second Tab can't reach a hidden action.
      handoff = task.spawn(async () => {
        await task.wait()
        await task.wait()
        if (!editor.Focused() || !fit()) return
        if (forward) Layout.Focus("loom-filter-options")
        else tree.search.Focus()
      })
    })
    return () =>
      ui.col({ h: 1, w: 1, clip: true }, [
        ui.field({
          key: forward ? "loom-next" : "loom-prev",
          editor,
          keys: ["Tab", "Shift+Tab"],
          variant: "bare",
          w: 16,
          h: 16,
          label: "Skip OpenCode list",
        }),
      ])
  }
  const afterTree = guard(true)
  const beforeFooter = guard(false)
  function sidebar() {
    changed.Version()
    // A Tab stop on the native list survives a resize that moves it offscreen.
    // Desktop exposes no focused key. Redirect once on return from the short
    // layout, leaving editors, dialogs and side panels alone.
    if (short && fit()) {
      refocus?.cancel()
      refocus = task.defer(() => {
        if (!fit() || Dialog.AnyOpen() || Composer.Focused() || Layout.RegionFocused() || tree.search.Focused()) return
        Layout.Focus("loom-filter-options")
      })
    }
    if (height) short = height < fitHeight && wantsFit()
    if (layout.Get() === "right") return null
    if (short) {
      tree.detach()
      return null
    }
    if (layout.Get() === "native") {
      tree.detach()
      return ui.row({ h: 28, w: "full", align: "center" }, [
        ui.frame(
          {
            direction: "row",
            key: "loom-show",
            role: "button",
            label: "Show worktrees",
            grow: 1,
            minW: 0,
            h: 28,
            px: 8,
            align: "center",
            hover: "surface-hover",
            radius: 6,
            gap: 8,
            onPress: restore,
            onContextMenu: (event) => void options(event),
          },
          [ui.icon("folder", { size: 16 }), ui.text("Worktrees", { truncate: true, grow: 1 })],
        ),
      ])
    }
    const header = App.Platform === "windows" ? 0 : 50
    const available = height - header - 10 - (layout.Get() === "sessions" && fit() ? 0 : 147)
    const h = fit() ? Math.ceil(available) + 1 : Math.min(available - 105, Math.floor(available * 0.68))
    if (h < minimumTreeHeight) {
      tree.detach()
      return null
    }
    const footer = fit()
      ? afterTree()
      : ui.row({ h: 22, w: "full", align: "center", pl: 8 }, [
          ui.text("OpenCode", { size: 12, weight: "medium", color: "text-muted" }),
        ])
    renderedRequest = searchRequest.Version()
    return tree.render(false, h, filters(), footer, () => open("messages"))
  }
  ctx.AddSlot({
    at: "window.right",
    id: "metrics",
    render: (_, bounds) => {
      const next = bounds.height && Number.isFinite(bounds.height) ? Math.max(0, bounds.height) : 0
      if (next !== height) {
        height = next
        changed.Fire()
      }
      if (layout.Get() !== "right") return null
      if (Layout.Narrow() || (bounds.width ?? 0) < 900 || !height) {
        tree.detach()
        return null
      }
      renderedRequest = searchRequest.Version()
      return ui.col({ key: "loom-right", w: 280, h: "full", pr: 10, pb: 10 }, [
        tree.render(false, "full", filters(), undefined, () => open("messages")),
      ])
    },
  })
  ctx.AddSlot({ at: "sidebar.section", id: "worktrees", order: -100, render: sidebar })
  ctx.AddSlot({
    at: "sidebar.footer",
    id: "skip",
    // Reverse traversal enters the footer from its last item. Skip other
    // clipped footers along with the native navigation.
    order: 10000,
    render: () => {
      changed.Version()
      return fit() ? beforeFooter() : null
    },
  })
  /** @param {string} id @param {string} title @param {()=>void} run @param {string} [bind] */
  function command(id, title, run, bind) {
    ctx.AddCommand({ id, title: "Loom: " + title, bind, editable: true, run })
  }
  command("left-sidebar", "Switch between worktrees and OpenCode list", restore, "mod+alt+l")
  command("dock", "Toggle worktrees on the right", dock, "mod+alt+r")
  command("refresh", "Refresh worktrees", () => void data.refresh())
  addSetting(ctx, {
    id: "popup-shortcut",
    title: "Sessions shortcut",
    description: "To change this shortcut, open Settings → Shortcuts and search for Loom: Sessions.",
    keywords: "Loom pop-up hotkey keybind",
    render: () => ui.text(Commands.Keybind(ctx.id + ".toggle") || "Unassigned", { size: 13 }),
  })
  // Desktop moves titlebar items to the sidebar footer in wide windows.
  ctx.AddTitlebarItem({
    id: "sessions",
    show: () => (Layout.Narrow() ? { label: "Sessions", icon: "magnifying-glass" } : null),
    run: () => open(),
  })
  ctx.AddCommand({
    id: "search-sidebar",
    title: "Loom: Search sidebar",
    bind: "mod+alt+s",
    editable: true,
    enabled: () => !Dialog.AnyOpen() && !Composer.Composing(),
    run: () => {
      searchFocus?.cancel()
      if (layout.Get() === "native" || Layout.Narrow()) return navigate(searchSessions)
      // Top tabs leave a focused editor unmounted. A collapsed sidebar still
      // renders its inert field, but drops focus on the next frame.
      searchRequest.Fire()
      tree.search.Focus()
      tree.search.SelectAll()
      searchFocus = task.spawn(async () => {
        await task.wait()
        await task.wait()
        if (Dialog.AnyOpen() || Composer.Composing()) return
        if (renderedRequest === searchRequest.Version() && tree.search.Focused()) return
        tree.search.Blur()
        navigate(searchSessions)
      })
    },
  })
  command("next-session", "Next session in tree", () => tree.move(1))
  command("previous-session", "Previous session in tree", () => tree.move(-1))
  const shiftTab = Store.Value("shiftTab", { enabled: true })
  addSetting(ctx, {
    id: "shift-tab",
    title: "Open Sessions with Shift+Tab in the composer",
    render: () =>
      ui.switch({
        label: "Shift+Tab in the composer",
        checked: shiftTab.Get().enabled,
        onChange: () => shiftTab.Set({ enabled: !shiftTab.Get().enabled }),
      }),
  })
  ctx.AddCommand({
    id: "composer-sessions",
    title: "Loom: Sessions from composer",
    bind: "shift+tab",
    editable: true,
    enabled: () =>
      shiftTab.Get().enabled && Composer.Focused() && !Composer.Picker() && !Composer.Composing() && !Dialog.AnyOpen(),
    run: () => open(),
  })
}

module.exports = { installLayout }
