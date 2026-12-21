const ui = require("@opencode/ui")
const { createChangesEmbed } = require("./changes-embed")
const { changesReads } = require("./changes-reads")
const { sources, workingBase } = require("./changes-source")
const { lastTurn } = require("./changes-turn")
const { insertQuote } = require("./changes-agent")
const { diffReview } = require("./changes-review")
const { panelRoute } = require("./panel-history")
const { workingWrites } = require("./changes-write")
const { savedValue } = require("./stores")
const { changesState } = require("./changes-state")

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
      "v2-overlay-simple-overlay-pressed": theme.Resolve("surface-press"),
      "v2-icon-icon-muted": theme.Resolve("icon-weak"),
      "v2-icon-icon-base": theme.Resolve("icon-base"),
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

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./git-actions").installGit>} git
 * @param {ReturnType<typeof import("./panels").installPanels>} panels @param {(ref:import("./pr-dashboard-model").Ref)=>void} reloadPr */
function installChanges(ctx, data, git, panels, reloadPr) {
  const { Sessions, Layout, System, Theme, App, Dialog } = ctx.services
  const state = changesState(ctx)
  const bases = savedValue(ctx.services.Store, "reviewBases", {
    list: /** @type {{directory:string,branch:string,base:string}[]} */ ([]),
  })
  const prompts = savedValue(ctx.services.Store, "prompts", { list: /** @type {{key:string,text:string}[]} */ ([]) })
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
      sourcePicker.ready(binding, (source, pr) => {
        reads = changesReads(data.rpc, binding, (reply) => embed.send(binding, reply), {
          source,
          base: (branch) => workingBase(data, binding.directory, branch, bases.Get().list),
          turn: () => lastTurn(ctx, binding.sessionId),
          review: pr ? diffReview(data.rpc, binding, pr, ctx, () => reloadPr(pr)) : undefined,
          write:
            binding.tab === "changes"
              ? workingWrites(
                  ctx,
                  data,
                  git,
                  binding,
                  panels.exit,
                  prompts.Get().list.find((p) => p.key === "changes.commitDraftPrompt")?.text,
                )
              : undefined,
        })
        const saved = state.initial(binding)
        const jump = data.changes.takeJump(binding)
        const working = data.changes.take(binding)
        const initial = {
          ...saved,
          editor: binding.tab === "changes" ? data.openIn.describe() : undefined,
          review: pr?.viewer && pr.headSha ? { id: pr.id, headSha: pr.headSha } : undefined,
          spots: jump ? [jump] : saved.spots,
          theme: appearance(Theme),
          platform: App.Platform,
          explain: prompts.Get().list.find((p) => p.key === "changes.explainPrompt")?.text,
          polishPrompt: prompts.Get().list.find((p) => p.key === "text.polishPrompt")?.text,
          working: !!working,
          retryDraft: working === "draft",
          branch: pr?.branch,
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
      if (message.kind === "quote") return insertQuote(ctx, binding, message, panels.exit)
      if (message.kind === "settings") return state.update(binding, message)
      if (message.kind === "openFiles") {
        const route = panelRoute(binding.tab)
        if (route?.repo && route.number)
          System.OpenExternal(`https://github.com/${route.repo}/pull/${route.number}/files`)
        return
      }
      if (
        message.kind === "copy" &&
        "text" in message &&
        typeof message.text === "string" &&
        message.text.length <= 1024 * 1024
      )
        return System.CopyText(message.text)
      if (binding.tab !== "changes") return
      if (message.kind === "openIn" && "file" in message) {
        const { file } = message
        if (file !== null && typeof file !== "string") return
        const current = () => {
          const session = Sessions.Routed()
          return (
            owner === binding &&
            session?.id === binding.sessionId &&
            session.serverId === "local" &&
            session.directory === binding.directory &&
            Layout.PanelState(binding.tab, binding.sessionId) === "visible" &&
            (file === null || !!reads?.canOpen(file))
          )
        }
        if (current()) void data.openIn.open(binding.directory, file ?? undefined, current)
        return
      }
      if (message.kind === "refresh") return data.refreshFolder(binding.directory)
      if (message.kind === "switch" || message.kind === "retryPush") {
        panels.exit()
        task.defer(() => {
          if (owner === binding && Layout.PanelState(binding.tab, binding.sessionId) === "visible" && !Dialog.AnyOpen())
            void (message.kind === "switch"
              ? git.request("switch", binding.directory)
              : git.retryPush(binding.directory))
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
    if (!owner) return
    const working = data.changes.take(owner)
    if (working) embed.send(owner, { kind: "working", retryDraft: working === "draft" })
  })
  Theme.Changed.Connect(() => {
    if (owner) embed.send(owner, { kind: "theme", theme: appearance(Theme) })
  })
  data.openIn.changed.Connect(() => {
    if (owner?.tab === "changes") embed.send(owner, { kind: "editor", editor: data.openIn.describe() ?? null })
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
        if (Sessions.Routed()?.id === props.sessionId && owner?.tab === (props.instance || "changes")) embed.unbind()
      },
      render(props) {
        if (!local()) return ui.text("Git changes is available for local sessions.", { pad: 16, wrap: true })
        if (!props.active) return ui.col({}, [])
        const binding = identify(props)
        return sourcePicker.wrap(binding, embed.render(binding))
      },
    },
    "Inspect uncommitted files and branch commits",
  )
}
module.exports = { installChanges, appearance }
