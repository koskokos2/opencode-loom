const ui = require("@opencode/ui")
const { createChangesEmbed } = require("./changes-embed")
const { changesReads } = require("./changes-reads")
const { sources } = require("./changes-source")
const { lastTurn } = require("./changes-turn")
const { changesState } = require("./changes-state")
const { panelRoute } = require("./panel-history")

/** @param {ThemeService} theme @returns {import("../src/changes-panel/page-state").PageTheme} */
function appearance(theme) {
  return {
    dark: theme.IsDark(),
    sans: theme.Font("sans"),
    mono: theme.Font("mono"),
    colors: {
      "v2-background-bg-base": theme.Resolve("bg-base"),
      "v2-background-bg-layer-01": theme.Resolve("surface-1"),
      "v2-background-bg-layer-02": theme.Resolve("surface-2"),
      "v2-border-border-base": theme.Resolve("border-base"),
      "v2-border-border-strong": theme.Resolve("border-strong"),
      "v2-overlay-simple-overlay-hover": theme.Resolve("surface-hover"),
      "v2-text-text-base": theme.Resolve("text-base"),
      "v2-text-text-faint": theme.Resolve("text-faint"),
      "v2-text-text-muted": theme.Resolve("text-muted"),
      "v2-text-text-weak": theme.Resolve("text-weak"),
      "v2-text-action-primary-base": theme.Resolve("text-interactive"),
      "v2-state-fg-danger": theme.Resolve("status-danger"),
      "v2-state-fg-success": theme.Resolve("status-success"),
      "v2-state-fg-warning": theme.Resolve("status-warning"),
      "syntax-critical": theme.Resolve("status-danger"),
      "syntax-info": theme.Resolve("status-info"),
      "syntax-warning": theme.Resolve("status-warning"),
      "syntax-diff-add": theme.Resolve("status-success"),
      "syntax-diff-delete": theme.Resolve("status-danger"),
      "syntax-comment": theme.Resolve("text-muted"),
      "syntax-punctuation": theme.Resolve("text-weak"),
      "syntax-operator": theme.Resolve("text-strong"),
      "syntax-constant": theme.Resolve("status-warning"),
      "syntax-variable": theme.Resolve("text-strong"),
      "syntax-keyword": theme.Resolve("text-interactive"),
      "syntax-string": theme.Resolve("status-success"),
      "syntax-regexp": theme.Resolve("status-danger"),
      "syntax-type": theme.Resolve("status-info"),
      "syntax-property": theme.Resolve("status-info"),
      "syntax-primitive": theme.Resolve("text-interactive"),
    },
  }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {TreeView} tree @param {ReturnType<typeof import("./panels").installPanels>} panels */
function installChanges(ctx, data, tree, panels) {
  const { Sessions, Layout, System, Theme, App, Dialog } = ctx.services
  const state = changesState(ctx)
  /** @type {import("./changes-embed").Binding|undefined} */
  let owner
  /** @type {ReturnType<typeof changesReads>|undefined} */
  let reads
  /** @param {PanelProps} props */
  const identify = ({ sessionId, directory, instance }) => ({ sessionId, directory, tab: instance || "changes" })
  const sourcePicker = sources(ctx, data, (binding) => {
    if (owner !== binding) return
    embed.unbind()
    embed.bind(binding)
  })
  const embed = createChangesEmbed(ctx, () => require("./generated/changes-page"), {
    unbound() {
      sourcePicker.reset()
      owner = undefined
      reads?.close()
      reads = undefined
    },
    ready(binding) {
      owner = binding
      sourcePicker.ready(binding, (source) => {
        reads = changesReads(
          data.rpc,
          binding,
          (reply) => embed.send(binding, reply),
          source,
          () => lastTurn(ctx, binding.sessionId),
        )
        const route = panelRoute(binding.tab)
        const saved = state.initial(binding)
        const jump = data.changes.takeJump(binding)
        const initial = {
          ...saved,
          spots: jump ? [jump] : saved.spots,
          theme: appearance(Theme),
          platform: App.Platform,
          working: binding.tab === "changes" && data.changes.take(binding),
          branch:
            source?.branch ??
            (route?.repo && route.number ? tree.prBranch({ repo: route.repo, number: route.number }) : undefined),
          comparison: source
            ? { directory: source.directory, headSha: source.headSha, base: source.base, baseSha: source.baseSha }
            : undefined,
        }
        if (!embed.send(binding, { kind: "render", initial })) embed.fail("Could not send the saved Changes view.")
      })
    },
    receive(binding, message) {
      if (!message || typeof message !== "object" || !("kind" in message) || binding !== owner) return
      if (message.kind === "read" || message.kind === "cancel") return void reads?.receive(message)
      if (message.kind === "failure") return embed.fail("Could not draw Git changes.")
      if (message.kind === "settings") return state.update(binding, message)
      if (
        message.kind === "copy" &&
        "text" in message &&
        typeof message.text === "string" &&
        message.text.length <= 1024 * 1024
      )
        return System.CopyText(message.text)
      if (binding.tab !== "changes") return
      if (message.kind === "refresh") return data.refreshFolder(binding.directory)
      if (message.kind === "switch") {
        panels.exit()
        task.defer(() => {
          if (owner === binding && Layout.PanelState(binding.tab, binding.sessionId) === "visible" && !Dialog.AnyOpen())
            void tree.git.request("switch", binding.directory)
        })
      }
    },
  })
  data.changes.onOpen(() => {
    if (owner && data.changes.pendingJump(owner)) {
      const binding = owner
      embed.unbind()
      embed.bind(binding)
      return
    }
    if (owner?.tab === "changes" && data.changes.take(owner)) embed.send(owner, { kind: "working" })
  })
  Theme.Changed.Connect(() => {
    if (owner) embed.send(owner, { kind: "theme", theme: appearance(Theme) })
  })
  for (const name of ["session.step.ended", "session.idle", "session.revert.committed"]) {
    ctx.services.Server.OnEvent(name, { server: "local" }).Connect((event) => {
      const payload = /** @type {unknown} */ (event.data)
      if (
        owner?.tab === "changes" &&
        payload &&
        typeof payload === "object" &&
        "sessionID" in payload &&
        payload.sessionID === owner.sessionId &&
        Layout.PanelState(owner.tab, owner.sessionId) === "visible"
      )
        embed.send(owner, { kind: "turn" })
    })
  }
  ctx.services.Server.OnEvent("rpc.opencode-worktree-sidebar.changed", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (
      owner?.tab === "changes" &&
      payload &&
      typeof payload === "object" &&
      "directory" in payload &&
      payload.directory === owner.directory &&
      Layout.PanelState(owner.tab, owner.sessionId) === "visible"
    )
      embed.send(owner, { kind: "changed" })
  })
  function local() {
    return Sessions.Routed()?.serverId === "local"
  }
  ctx.AddCommand({ id: "changes", title: "Loom: Git changes", enabled: local, run: () => Layout.OpenPanel("changes") })
  panels.register(
    {
      id: "changes",
      title: "Git changes",
      focus(props) {
        if (local()) embed.bind(identify(props))
      },
      close(props) {
        sourcePicker.close(identify(props))
        if (Sessions.Routed()?.id === props.sessionId && owner?.tab === (props.instance || "changes")) embed.unbind()
      },
      render(props) {
        if (!local()) return ui.text("Git changes is available for local sessions.", { wrap: true })
        if (!props.active) return ui.col({}, [])
        const binding = identify(props)
        return sourcePicker.wrap(binding, embed.render(binding))
      },
    },
    "Inspect uncommitted files and branch commits",
  )
}
module.exports = { installChanges, appearance }
