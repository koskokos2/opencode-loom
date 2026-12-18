const ui = require("@opencode/ui")

// 2.6 measures sidebar.section before its shrinkable native list. Only an
// explicit fit may use that space: the host does not expose its tab layout.
/** @param {WindowContext} ctx @param {TreeView} tree @param {TreeData} data @param {()=>void} openPanel @param {(id?:string)=>void} open */
function installLayout(ctx, tree, data, openPanel, open) {
  const { Store, App, Layout, Menu, Commands, Sessions, Tabs, Composer, Dialog } = ctx.services
  const layout = Store.Value("sidebar-layout", "split")
  const changed = ctx.CreateSignal()
  let height = 0
  let reveal = false
  const searchRequest = ctx.CreateSignal()
  let renderedRequest = -1
  /** @type {TaskHandle|undefined} */
  let searchFocus
  ctx.Disposing.Connect(() => searchFocus?.cancel())
  /** @type {TaskHandle|undefined} */
  let focus
  /** @type {ToastHandle|undefined} */
  let instruction
  function stopReveal() {
    reveal = false
    focus?.cancel()
    instruction?.Dismiss()
    instruction = undefined
  }
  ctx.Disposing.Connect(stopReveal)
  const fit = () => !reveal && height >= 430 && (layout.Get() === "side" || layout.Get() === "sessions")
  /** @param {string} value */
  const set = (value) => {
    stopReveal()
    layout.Set(value)
    changed.Fire()
  }
  const restore = () => set(layout.Get() === "native" ? "split" : "native")
  const dock = () => set(layout.Get() === "right" ? "native" : "right")
  const modes = [
    { id: "sessions", title: "Fit Sidebar" },
    { id: "side", title: "Fit side tabs" },
    { id: "split", title: "Keep OpenCode list below" },
    { id: "right", title: "Dock on right" },
    { id: "native", title: "Show OpenCode list" },
  ]
  ctx.AddSetting({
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
  const searchSessions = { id: "search", title: "Search sessions", icon: "magnifying-glass", command: "sessions" }
  const commands = [
    { id: "new", title: "New session", icon: "edit", command: "session.new" },
    searchSessions,
    { id: "automations", title: "Automations", icon: "clock", command: "automations.open" },
    { id: "settings", title: "Settings", icon: "settings-gear", command: "settings" },
  ]
  /** @param {typeof commands[number]} action */
  function navigate(action) {
    try {
      if (Commands.Run(action.command)) return
    } catch {
      // Some hosts restrict commands to the calling plugin.
    }
    if (action.id === "settings") return Layout.OpenSettings()
    if (action.id === "new") {
      const active = Tabs.List().find((tab) => tab.active)
      Tabs.Open(active ? { server: active.server, directory: active.directory } : {})
      return
    }
    if (action.id === "search") return open("all")
    // Automations has no plugin API. Show the actual control and hand it
    // focus without changing the saved fit or sending synthetic input.
    reveal = true
    changed.Fire()
    focus = task.delay(0.08, () => {
      if (!reveal) return
      Layout.Focus("nav-automations")
      instruction = ctx.services.Toast.Show({ title: "Press Enter to open Automations" })
    })
  }
  Sessions.RoutedChanged.Connect(() => {
    if (!reveal) return
    stopReveal()
    changed.Fire()
    Layout.Focus("loom-options")
  })
  async function options() {
    /** @type {MenuEntry[]} */
    const items = []
    if (fit() && layout.Get() === "sessions") {
      for (const { id, title, icon } of commands) items.push({ id, title, icon })
      items.push({ kind: "separator" })
    }
    if (Sessions.Routed()?.serverId === "local") items.push({ id: "session", title: "Session actions" })
    if (Sessions.Routed()) items.push({ id: "prs", title: "Pull requests" })
    items.push({ id: "aliases", title: "Model aliases" })
    if (data.prefs.options().hidden.size) items.push({ id: "hidden", title: "Hidden folders" })
    items.push({ id: "refresh", title: "Refresh Git status" }, { kind: "separator" })
    for (const mode of modes) items.push({ ...mode, checked: layout.Get() === mode.id })
    const choice = await Menu.OpenAsync({ anchorKey: "loom-options", items })
    const action = commands.find((c) => c.id === choice)
    if (action) navigate(action)
    if (choice === "prs") openPanel()
    if (choice === "aliases") tree.aliases.show()
    if (choice === "session") tree.currentMenu()
    if (choice === "hidden") await data.prefs.restore(true)
    if (choice === "refresh") await data.refresh()
    if (choice && modes.some((m) => m.id === choice)) set(choice)
  }
  const button = () =>
    ui.box(
      {
        key: "loom-options",
        role: "button",
        label: "Worktree options",
        help: "Worktree options",
        focusable: true,
        w: 24,
        h: 24,
        center: true,
        radius: 5,
        hover: "surface-hover",
        onPress: () => void options(),
      },
      [ui.text("•••", { size: 10, color: "text-weak" })],
    )

  // A displaced native list still participates in Tab traversal on 2.6.0.
  /** @param {boolean} forward */
  function guard(forward) {
    const editor = ctx.CreateEditor()
    // Read-only bare fields are skipped by Tab on 2.6.0. Clear any input
    // delivered in the same frame as the focus handoff.
    editor.Changed.Connect(() => {
      if (editor.Text()) editor.SetText("")
    })
    editor.FocusChanged.Connect((focused) => {
      if (!focused || !fit()) return
      editor.Blur()
      if (!forward) Layout.Focus("loom-options")
      else if (!Sessions.Routed() && Tabs.List().some((t) => t.kind === "draft" && t.active)) Composer.Focus()
      else Layout.Focus("main-content")
    })
    return () =>
      ui.col({ h: 1, w: 1, clip: true }, [
        ui.field({
          key: forward ? "loom-next" : "loom-prev",
          editor,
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
    if (layout.Get() === "right") return null
    if (layout.Get() === "native")
      return ui.row({ h: 28, w: "full", align: "center" }, [
        ui.row(
          {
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
          },
          [ui.icon("folder", { size: 16 }), ui.text("Worktrees", { truncate: true, grow: 1 })],
        ),
        button(),
      ])
    const header = App.Platform === "windows" ? 0 : 50
    const available = height - header - 10 - (layout.Get() === "sessions" && fit() ? 0 : 147)
    const h = fit() ? Math.ceil(available) + 1 : Math.min(available - 105, Math.floor(available * 0.68))
    if (h < 92) return null
    const footer = reveal
      ? ui.button({ key: "loom-refit", text: "Fit Sidebar", size: "small", onPress: () => set("sessions") })
      : fit()
        ? afterTree()
        : ui.row({ h: 22, w: "full", align: "center", pl: 8 }, [
            ui.text("OpenCode", { size: 12, weight: "medium", color: "text-muted" }),
          ])
    renderedRequest = searchRequest.Version()
    return tree.render(false, h, button(), footer)
  }
  ctx.AddSlot({
    at: "window.right",
    id: "metrics",
    render: (_, bounds) => {
      const next = Math.max(0, bounds.height ?? 0)
      if (next !== height) {
        height = next
        changed.Fire()
      }
      if (layout.Get() !== "right" || Layout.Narrow() || (bounds.width ?? 0) < 900 || !height) return null
      renderedRequest = searchRequest.Version()
      return ui.col({ key: "loom-right", w: 280, h: "full", pr: 10, pb: 10 }, [tree.render(false, "full", button())])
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
  command("toggle", "Sessions", () => open(), "mod+shift+e")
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
  ctx.AddSetting({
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
    enabled: () => shiftTab.Get().enabled && Composer.Focused() && !Composer.Picker() && !Dialog.AnyOpen(),
    run: () => open(),
  })
}

module.exports = { installLayout }
