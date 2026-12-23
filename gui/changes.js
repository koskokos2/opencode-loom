const ui = require("@opencode/ui")
const { createChangesEmbed } = require("./changes-embed")
const { changesReads } = require("./changes-reads")
const { pagePr, sources, workingBase } = require("./changes-source")
const { lastTurn } = require("./changes-turn")
const { insertQuote } = require("./changes-agent")
const { branchPrOf, branchReview } = require("./changes-branch")
const { diffReview } = require("./changes-review")
const { shownDiffs } = require("./changes-shown")
const { panelRoute } = require("./panel-history")
const { workingWrites } = require("./changes-write")
const { savedValue } = require("./stores")
const { changesState } = require("./changes-state")
const { recovery } = require("./recovery")
const { pageFailures } = require("./changes-failures")
const { lateMessages } = require("./changes-late")
const { pageToasts } = require("./changes-toasts")

/** @param {ThemeService} theme @returns {import("../src/changes-panel/page-state").PageTheme} */
function appearance(theme) {
  const dark = theme.IsDark()
  const weak = theme.Resolve("text-weak")
  const base = theme.Resolve("text-base")
  const strong = theme.Resolve("text-strong")
  return {
    dark,
    sans: theme.Font("sans"),
    mono: theme.Font("mono"),
    // Tokens left out here keep Desktop 2.5's fixed values from the page's copy of its kit.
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
      "v2-text-text-base": base,
      "v2-text-text-faint": theme.Resolve("text-faint"),
      "v2-text-text-muted": theme.Resolve("text-muted"),
      "v2-state-fg-danger": theme.Resolve("status-danger"),
      "v2-state-fg-success": theme.Resolve("status-success"),
      "v2-state-fg-warning": theme.Resolve("status-warning"),
      // Desktop 2.5's syntax and diff colours for its standard themes.
      "syntax-critical": theme.Resolve("status-danger"),
      "syntax-info": dark ? "#93e9f6" : "#0092a8",
      "syntax-warning": theme.Resolve("status-warning"),
      "syntax-diff-add": dark ? "#9bcd97" : "#3a8437",
      "syntax-diff-delete": dark ? "#faa494" : "#ca2d17",
      "syntax-comment": weak,
      "syntax-punctuation": dark ? weak : base,
      "syntax-operator": dark ? weak : base,
      "syntax-constant": dark ? "#93e9f6" : "#007b80",
      "syntax-variable": strong,
      "syntax-keyword": weak,
      "syntax-string": dark ? "#00ceb9" : "#006656",
      "syntax-regexp": base,
      "syntax-type": dark ? "#ecf58c" : "#596600",
      "syntax-property": dark ? "#ff9ae2" : "#ed6dc8",
      "syntax-primitive": dark ? "#ffba92" : "#fb4804",
    },
  }
}

/** @param {unknown} value @returns {import("../src/git-recovery").FailureReport|undefined} */
function failureReport(value) {
  if (
    !value ||
    typeof value !== "object" ||
    !("action" in value) ||
    typeof value.action !== "string" ||
    !("source" in value) ||
    typeof value.source !== "string" ||
    !("directory" in value) ||
    typeof value.directory !== "string" ||
    !("output" in value) ||
    typeof value.output !== "string" ||
    !("at" in value) ||
    typeof value.at !== "number"
  )
    return
  const details =
    "details" in value && Array.isArray(value.details)
      ? value.details.flatMap((/** @type {unknown} */ d) =>
          d && typeof d === "object" && "label" in d && "text" in d
            ? typeof d.label === "string" && typeof d.text === "string"
              ? [{ label: d.label, text: d.text }]
              : []
            : [],
        )
      : []
  const pr =
    "pr" in value &&
    value.pr &&
    typeof value.pr === "object" &&
    "repo" in value.pr &&
    typeof value.pr.repo === "string" &&
    "number" in value.pr &&
    typeof value.pr.number === "number"
      ? { repo: value.pr.repo, number: value.pr.number }
      : undefined
  return {
    action: value.action,
    source: value.source,
    directory: value.directory,
    output: value.output,
    at: value.at,
    ...(details.length ? { details } : {}),
    ...(pr ? { pr } : {}),
    ...("command" in value && typeof value.command === "string" ? { command: value.command } : {}),
  }
}

/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./git-actions").installGit>} git
 * @param {ReturnType<typeof import("./panels").installPanels>} panels @param {{afterWrite:(pr:import("./pr-dashboard-model").Ref)=>void,seen:(pr:import("./pr-history").Detail)=>void,known:import("./changes-source").Known}} prPanel */
function installChanges(ctx, data, git, panels, prPanel) {
  const { Sessions, Layout, System, Theme, App, Dialog } = ctx.services
  const state = changesState(ctx)
  const fixes = recovery(ctx)
  const failed = pageFailures(ctx, git, fixes)
  const late = lateMessages(ctx, (binding, message) => {
    if (!owner || !reads) return false
    const { sessionId, directory, tab } = owner
    const shown = sessionId === binding.sessionId && directory === binding.directory && tab === binding.tab
    return shown && embed.send(owner, message)
  })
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
  const diffs = shownDiffs(ctx, data, prPanel.known)
  const prSource = sources(
    ctx,
    data,
    (binding, message) => {
      if ("kind" in message && message.kind === "prFailed") diffs.failed()
      return owner === binding && embed.send(binding, message)
    },
    (pr) => {
      diffs.heard(pr)
      prPanel.seen(pr)
    },
    prPanel.known,
  )
  /** @type {import("./changes-review").Listed} */
  let listed = { paths: new Set() }
  /** @param {import("./changes-embed").Binding} binding @param {import("./changes-source").Revision|undefined} pr */
  const reviewOf = (binding, pr) =>
    pr
      ? diffReview(data.rpc, binding, pr, ctx, () => prPanel.afterWrite(pr), {
          listed,
          moved: () => prSource.moved(binding),
        })
      : undefined
  /** The PR of the folder's branch, as the page last heard of it. */
  let toldPr = ""
  /** @param {import("./changes-embed").Binding} binding */
  function branchPr(binding) {
    const pr = binding.tab === "changes" ? branchPrOf(data, binding.directory) : undefined
    if (!pr) return
    const { repo, branch, base, number, title, url, id, headSha, baseSha } = pr
    return { repo, branch, base, number, title, url, state: pr.state, id, headSha, baseSha }
  }
  function tellPr() {
    if (!owner || !reads || owner.tab !== "changes") return
    const pr = branchPr(owner)
    const next = JSON.stringify(pr ?? null)
    if (next !== toldPr && embed.send(owner, { kind: "branchPr", pr: pr ?? null })) toldPr = next
  }
  const embed = createChangesEmbed(ctx, () => require("./generated/changes-page"), {
    theme: () => appearance(Theme),
    failed: diffs.failed,
    unbound() {
      prSource.reset()
      listed = { paths: new Set() }
      diffs.reset()
      owner = undefined
      reads?.close()
      reads = undefined
    },
    ready(binding) {
      owner = binding
      prSource.ready(binding, (shown) => {
        reads = changesReads(data.rpc, binding, (reply) => embed.send(binding, reply), {
          source: shown.source,
          base: (branch) => workingBase(data, binding.directory, branch, bases.Get().list),
          turn: () => lastTurn(ctx, binding.sessionId),
          late: (method, input, value) => late.arrived(binding, method, input, value),
          review:
            binding.tab === "changes"
              ? branchReview(ctx, data, binding, {
                  known: prPanel.known,
                  afterWrite: prPanel.afterWrite,
                  moved: data.refreshBranches,
                })
              : reviewOf(binding, shown.pr),
          drew: diffs.drew,
          quote: (input) => insertQuote(ctx, binding, input, panels.exit),
          write:
            binding.tab === "changes"
              ? workingWrites(
                  ctx,
                  data,
                  git,
                  binding,
                  panels.exit,
                  prompts.Get().list.find((p) => p.key === "changes.commitDraftPrompt")?.text,
                  failed.settle,
                  () => late.committed(binding.directory),
                )
              : undefined,
        })
        const saved = state.initial(binding)
        const jump = data.changes.takeJump(binding)
        const working = data.changes.take(binding)
        const pr = branchPr(binding)
        toldPr = JSON.stringify(pr ?? null)
        const initial = {
          ...saved,
          branchPr: pr,
          editor: binding.tab === "changes" ? data.openIn.describe() : undefined,
          ...pagePr(shown),
          spots: jump ? [jump] : saved.spots,
          reveal: jump,
          theme: appearance(Theme),
          platform: App.Platform,
          explain: prompts.Get().list.find((p) => p.key === "changes.explainPrompt")?.text,
          polishPrompt: prompts.Get().list.find((p) => p.key === "text.polishPrompt")?.text,
          working: !!working,
          retryDraft: working === "draft",
        }
        if (!embed.send(binding, { kind: "render", initial })) embed.fail("Could not send the saved Changes view.")
        late.deliver(binding)
      })
    },
    receive(binding, message) {
      if (!message || typeof message !== "object" || !("kind" in message) || binding !== owner) return
      if (message.kind === "read" || message.kind === "cancel") return void reads?.receive(message)
      if (message.kind === "failure") return embed.fail("Could not draw Git changes.")
      if (message.kind === "refreshPr") return void prSource.refresh(binding)
      if (message.kind === "prShown") {
        const shown = prSource.accept(binding, "id" in message ? message.id : undefined)
        if (shown) reads?.update({ source: shown.source, review: reviewOf(binding, shown.pr) })
        return
      }
      if (message.kind === "settings") return state.update(binding, message)
      if (message.kind === "toast") return pageToast(binding, message)
      if (message.kind === "failureReport" || message.kind === "fix") {
        const report = "report" in message ? failureReport(message.report) : undefined
        if (!report) return
        if (message.kind === "fix") return fixes.fix(report)
        const title = "title" in message && typeof message.title === "string" ? message.title : "Git action failed"
        const headline = "headline" in message && typeof message.headline === "string" ? message.headline : undefined
        return failed.show(report.directory, { title, description: headline }, report)
      }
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
  const pageToast = pageToasts(ctx, {
    failed: failed.show,
    send: embed.send,
    useDraft: (directory, message) => late.use(directory, message, owner),
  })
  data.changes.onOpen(() => {
    // Until the diff is drawn the thread to show waits, and goes with the first view.
    if (owner && data.changes.pendingJump(owner)) {
      if (reads) embed.send(owner, { kind: "reveal", spot: data.changes.takeJump(owner) })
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
    if (payload && typeof payload === "object" && "directory" in payload && typeof payload.directory === "string")
      prSource.folderChanged(payload.directory)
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
        if (!local()) return
        diffs.opened(identify(props))
        embed.bind(identify(props))
        if (owner) prSource.focus(owner)
        diffs.count()
      },
      close(props) {
        if (Sessions.Routed()?.id === props.sessionId && owner?.tab === (props.instance || "changes")) embed.unbind()
      },
      render(props) {
        if (!local()) return ui.text("Git changes is available for local sessions.", { pad: 16, wrap: true })
        if (!props.active) return ui.col({}, [])
        // Drawn again whenever the sidebar's data changes, which includes the branches' PRs.
        data.projects()
        task.defer(() => {
          tellPr()
          diffs.count()
        })
        const binding = identify(props)
        return embed.render(binding)
      },
    },
    "Inspect uncommitted files and branch commits",
  )
  return { observePr: prSource.observe }
}
module.exports = { installChanges, appearance }
