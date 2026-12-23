const { busyButtons } = require("./busy-buttons")
const { savedValue } = require("./stores")
const { scrollFades } = require("./scroll-fades")
const { promptSettings } = require("./prompt-settings")
const { tabRetention } = require("./tab-retention")
const { addSetting } = require("./settings-page")
/** @param {TreeData} data @param {ReturnType<ReturnType<typeof tabRetention>>} counts @param {boolean} connected */
function diagnostics(data, counts, connected) {
  const projects = data.projects()
  const state = data.rpc.metrics()
  return [
    `Local server: ${connected ? "Connected" : "Disconnected"}`,
    `Session tabs: ${counts.tabs} / ${counts.limit}`,
    `Protected drafts: ${counts.drafts}`,
    `Unknown draft state: ${counts.unknown}`,
    `Listed sessions: ${data.index.list().length}`,
    `Running sessions: ${data.agents.running.size}`,
    `Projects: ${projects.length}`,
    `Folders: ${projects.reduce((sum, p) => sum + p.directories.length, 0)}`,
    `Git states: ${data.git.size}`,
    `Branch pull requests: ${data.prs.size}`,
    `Active requests: ${state.active}`,
    `Active GitHub requests: ${state.github}`,
    `Completed requests: ${state.completed}`,
    `Failed requests: ${state.failed}`,
    `Last request: ${state.last} ms`,
  ].join("\n")
}
/** @param {WindowContext} ctx @param {TreeData} data @param {ReturnType<typeof import("./pr-data").createPrData>} records */
function installSettings(ctx, data, records) {
  const details = scrollFades(ctx)
  const changelog = scrollFades(ctx)
  const ui = require("@opencode/ui")
  const { Store, Server, Dialog, System, I18n, App, Toast } = ctx.services
  const counts = tabRetention(ctx, data)
  promptSettings(ctx)
  const polish = savedValue(Store, "polishButton", { enabled: true })
  addSetting(ctx, {
    id: "polish-button",
    title: "Show polish wand",
    keywords: "Loom writing grammar",
    description: "Show the wand in new Changes views. Only the selection or field contents are sent to the model.",
    render: () =>
      ui.switch({
        key: "loom-polish",
        label: "Show polish wand",
        checked: polish.Get().enabled,
        onChange: () => polish.Set({ enabled: !polish.Get().enabled }),
      }),
  })
  addSetting(ctx, {
    id: "sprint-prs",
    title: "Show Sprint in Pull requests",
    keywords: "Linear teams",
    render: () =>
      ui.switch({
        key: "loom-sprint-enabled",
        label: "Show Sprint",
        checked: records.enabled.Get().shown,
        onChange: () => records.enabled.Set({ shown: !records.enabled.Get().shown }),
      }),
  })
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  /** @type {{date:string,lines:string[]}[]} */
  const days = require("./generated/settings-text").days
  const layout = Store.Value("sidebar-layout", "sessions")
  const mode = () => {
    switch (layout.Get()) {
      case "sessions":
        return "Fit Sidebar"
      case "side":
        return "Fit side tabs"
      case "split":
        return "Keep OpenCode list below"
      case "right":
        return "Dock on right"
      case "native":
        return "Show OpenCode list"
      default:
        return "Unknown"
    }
  }
  const time = (/** @type {number} */ at) => (at ? I18n.Date(at, "monthDayYearTime") : "—")
  let quota = "—"
  let loading = false
  let disposed = false
  ctx.Disposing.Connect(() => {
    disposed = true
  })
  async function refresh() {
    changed.Fire()
    if (loading || !Server.IsLive()) return
    loading = true
    changed.Fire()
    quota = "…"
    try {
      const { rate } = await data.rpc("githubRateLimit", {})
      quota = rate ? `${rate.remaining} / ${rate.limit}` : "—"
    } catch {
      quota = "—"
    } finally {
      loading = false
      if (!disposed) changed.Fire()
    }
  }
  const report = () =>
    [
      diagnostics(data, counts(), Server.IsLive()),
      `Last completed fetch: ${time(data.lastFetch())}`,
      `Last successful PR read: ${time(data.rpc.lastPrRead())}`,
      `GitHub API remaining / limit: ${quota}`,
      `Worktree sidebar: ${mode()}`,
      `OpenCode Desktop: ${App.Version.match(/^\d+\.\d+\.\d+/)?.[0] || "—"}`,
      `Plugin SDK: ${require("./generated/settings-text").sdk}`,
    ].join("\n")
  ctx.AddDialog({
    id: "diagnostics",
    title: "Loom diagnostics",
    size: "large",
    render: () => {
      changed.Version()
      const text = report()
      return details.frame({ key: "loom-diagnostics-body", w: "full", h: "full", pad: 16, gap: 10, scrollY: true }, [
        ui.text("Counts and timings for this window. No names, folder paths, prompts or credentials.", {
          wrap: true,
          w: "full",
          size: 13,
        }),
        ui.code({ key: "loom-diagnostics-output", content: text, w: "full", wrap: true }),
        ui.row({ gap: 6 }, [
          buttons.button({
            key: "loom-diagnostics-refresh",
            text: "Refresh",
            busy: loading,
            onPress: () => void refresh(),
          }),
          ui.button({
            key: "loom-diagnostics-copy",
            text: "Copy diagnostics",
            onPress: () => {
              System.CopyText(text)
              Toast.Show({ title: "Diagnostics copied" })
            },
          }),
        ]),
      ])
    },
  })
  ctx.AddDialog({
    id: "changelog",
    title: "Loom changelog",
    size: "large",
    render: () =>
      changelog.frame(
        { key: "loom-release-notes", w: "full", h: "full", scrollY: true, gap: 8, pad: 16 },
        days.flatMap((day) => [
          ui.text(day.date, { weight: "semibold", size: 15, mt: 8 }),
          ...day.lines.map((line) => ui.text(line, { size: 13, w: "full", wrap: true })),
        ]),
      ),
  })
  for (const [id, title, description] of [
    ["diagnostics", "Diagnostics", "Check session, Git and request activity in this window."],
    ["changelog", "Changelog", `Latest update: ${days[0]?.date || ""}`],
  ]) {
    const open = () => {
      if (id === "diagnostics") void refresh()
      Dialog.Open(id)
    }
    addSetting(ctx, {
      id,
      title,
      description,
      keywords: "Loom performance activity release notes",
      render: () =>
        ui.button({ key: "loom-show-" + id, text: "View " + title.toLowerCase(), size: "small", onPress: open }),
    })
    ctx.AddCommand({ id, title: "Loom: " + title, run: open })
  }
}
module.exports = { installSettings, diagnostics }
