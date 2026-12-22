const ui = require("@opencode/ui")
const { savedValue } = require("./stores")
const { installPanelHistory, panelRoute } = require("./panel-history")

/** @typedef {{id:string,title:string,render:(props:PanelProps)=>UiNode,focus?: (props:PanelProps)=>void, close?:PanelSpec["onClose"], list?:PanelSpec["list"],launcher?:boolean}} Panel */
/** @typedef {{panel:Panel,props:PanelProps}} Owner */
/** Names the PR a tab is for, as its tab does. @param {Owner} owner */
function titleOf({ panel, props }) {
  const route = panelRoute(props.instance || "")
  return route?.number ? `#${route.number} ${route.panel === "pr" ? "PR" : "changes"}` : panel.title
}
/** @param {WindowContext} ctx */
function installPanels(ctx) {
  const { Sessions, Dialog, Layout, Store, Composer, Commands } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {Set<string>} */
  const registered = new Set()
  /** @type {Panel|undefined} */
  let changes
  const history = installPanelHistory(ctx, registered)
  const expanded = savedValue(Store, "expandedSessions", { list: /** @type {string[]} */ ([]) })
  /** @type {Map<string,Owner>} */
  const owners = new Map()
  /** @type {Owner|undefined} */
  let full
  /** @type {Map<string,TaskHandle>} */
  const pending = new Map()
  /** @param {Owner} owner */
  const key = ({ panel, props }) => props.instance || panel.id
  /** @param {Owner} owner */
  function visible(owner) {
    const { sessionId } = owner.props
    return Sessions.Routed()?.id === sessionId && Layout.PanelState(key(owner), sessionId) === "visible"
  }
  /** @param {string} [pane] */
  function current(pane) {
    changed.Version()
    if (Layout.Narrow()) return
    for (const owner of owners.values()) {
      if ((!pane || (owner.props.pane || "side") === pane) && visible(owner)) return owner
    }
  }
  /** @param {string} id @param {boolean} on */
  function remember(id, on) {
    const before = expanded.Get().list
    if (before.includes(id) === on) return
    const list = before.filter((item) => item !== id)
    if (on) list.push(id)
    expanded.Set({ list: list.slice(-100) })
  }
  /** @param {boolean} [forget] */
  function exit(forget = true) {
    const owner = full
    full = undefined
    if (!owner) return
    if (Dialog.IsOpen("full-width")) Dialog.Close()
    if (forget) remember(owner.props.sessionId, false)
    changed.Fire()
    if (forget && visible(owner))
      task.defer(() => {
        if (!Dialog.AnyOpen() && visible(owner)) Layout.Focus("loom-full-width-" + (owner.props.pane || "side"))
      })
  }
  /** @param {Owner} owner */
  function enter(owner) {
    if (!visible(owner) || Dialog.AnyOpen() || Layout.Narrow()) return
    full = owner
    remember(owner.props.sessionId, true)
    changed.Fire()
    Dialog.Open("full-width")
  }
  // A restored tab can be selected before a package finishes registering.
  // Its first active render is then the only signal that it needs data.
  /** @param {string} id */
  function activate(id) {
    if (pending.has(id)) return
    pending.set(
      id,
      task.defer(() => {
        pending.delete(id)
        const owner = owners.get(id)
        if (!owner || !visible(owner)) return
        history.changed(owner.props.sessionId)
        owner.panel.focus?.(owner.props)
        if (expanded.Get().list.includes(owner.props.sessionId)) enter(owner)
      }),
    )
  }
  function toggle() {
    if (full) return exit()
    const owner = current()
    if (owner) enter(owner)
  }
  function shortcut() {
    const bind = Commands.Keybind(ctx.id + ".full-width")
    return bind ? [bind] : []
  }
  ctx.AddCommand({
    id: "full-width",
    title: "Loom: Full width",
    bind: "mod+alt+f",
    editable: true,
    enabled: () => !Composer.Composing() && (Dialog.IsOpen("full-width") || (!Dialog.AnyOpen() && !!current())),
    run: toggle,
  })
  ctx.AddSlot({
    id: "full-width",
    at: "session.panel.end",
    render: (_, props) => {
      const owner = current(props.pane || "side")
      if (!owner || full || props.sessionId !== owner.props.sessionId) return null
      return ui.row({ align: "center" }, [
        ui.iconButton({
          key: "loom-full-width-" + (props.pane || "side"),
          icon: "opencode-worktree-sidebar:loom-expand-h",
          label: "Full width",
          variant: "ghost-muted",
          size: "small",
          onPress: () => enter(owner),
        }),
      ])
    },
  })
  ctx.AddDialog({
    id: "full-width",
    size: "fullscreen",
    title: "Full width",
    onDismiss: () => exit(),
    render: () => {
      changed.Version()
      if (!full || !visible(full) || Layout.Narrow()) {
        const owner = full
        task.defer(() => {
          if (full === owner) exit(false)
        })
        return null
      }
      return ui.frame({ key: "loom-expanded", w: "full", h: "full", pad: 8, keys: shortcut(), onKey: () => exit() }, [
        ui.row({ w: "full", align: "center", px: 8, dir: "ltr" }, [
          // macOS draws the window buttons over fullscreen dialogs. Balance
          // the 28-point collapse button so the title stays on the window axis.
          ui.box({ w: 28 }, []),
          ui.row({ grow: 1, minW: 0, justify: "center" }, [
            ui.text(titleOf(full), { key: "loom-expanded-title", weight: "medium", size: 14, truncate: true }),
          ]),
          ui.iconButton({
            key: "loom-collapse",
            icon: "opencode-worktree-sidebar:loom-collapse-h",
            label: "Exit full width",
            variant: "ghost-muted",
            onPress: () => exit(),
          }),
        ]),
        ui.col({ grow: 1, minH: 0, w: "full", clip: true }, [full.panel.render(full.props)]),
      ])
    },
  })
  Sessions.RoutedChanged.Connect(() => {
    if (full && !visible(full)) exit(false)
    owners.clear()
    changed.Fire()
  })
  ctx.Disposing.Connect(() => {
    for (const handle of pending.values()) handle.cancel()
  })
  /** @param {Panel} panel @param {string} description */
  function register(panel, description) {
    registered.add(panel.id)
    if (panel.id === "changes") changes = panel
    // Desktop routes every instance to the plugin's first list panel.
    // The PR list owns both PR tabs and their separate Changes instances.
    /** @param {PanelProps} props */
    const target = (props) => (props.instance?.startsWith("changes/") && changes ? changes : panel)
    ctx.AddPanel({
      id: panel.id,
      title: panel.title,
      description,
      launcher: panel.launcher,
      list: panel.list,
      onFocus: (props) => activate(props.instance || panel.id),
      onClose: (props) => {
        target(props).close?.(props)
        history.changed(props.sessionId)
        const id = props.instance || panel.id
        if (full && key(full) === id && props.sessionId === full.props.sessionId) exit()
        if (owners.get(id)?.props.sessionId === props.sessionId) owners.delete(id)
        changed.Fire()
      },
      render: (_, props) => {
        changed.Version()
        const id = props.instance || panel.id
        if (props.active && props.placement === "side" && props.sessionId === Sessions.Routed()?.id) {
          const previous = owners.get(id)
          owners.set(id, { panel: target(props), props })
          if (
            previous?.props.sessionId !== props.sessionId ||
            previous.props.pane !== props.pane ||
            previous.props.directory !== props.directory
          ) {
            activate(id)
            changed.Fire()
          }
        }
        // Only one surface may mount the editor or Chromium tab at a time.
        if (full && full.props.sessionId === props.sessionId && key(full) === id) return null
        return target(props).render(props)
      },
    })
  }
  return { register, exit, toggle, shortcut }
}
module.exports = { installPanels }
