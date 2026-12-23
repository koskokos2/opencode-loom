const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { savedValue } = require("./stores")
const { folderBatches } = require("./git-model")
/** @type {Record<string,string>} */
const text = require("./generated/git-text")
const { addSetting } = require("./settings-page")
/** @typedef {import("../src/rpc/git-types").RepoHealth} Health */

/** @param {WindowContext} ctx @param {TreeData} data @param {(health:Health)=>void} draft */
function installMaintenance(ctx, data, draft) {
  const reports = scrollFades(ctx)
  const { Store, System, Toast, Dialog, Server } = ctx.services
  const options = savedValue(Store, "maintenance", { enabled: true, branches: 300, stashes: 50 })
  /** @type {StoreValue<{repos:string[]}>} */
  const muted = savedValue(Store, "maintenanceMuted", { repos: [] })
  /** @type {StoreValue<{list:{repo:string,at:number}[]}>} */
  const shown = savedValue(Store, "maintenanceShown", { list: [] })
  /** @type {Map<string,Health>} */
  const findings = new Map()
  /** @type {Map<string,ToastHandle>} */
  const handles = new Map()
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  let disposed = false
  const isDisposed = () => disposed
  let loading = false
  let queued = false
  let error = ""
  /** @param {string} repo */
  function dismiss(repo) {
    handles.get(repo)?.Dismiss()
    handles.delete(repo)
  }
  /** @param {string} repo @param {boolean} value */
  function mute(repo, value) {
    const repos = muted.Get().repos.filter((key) => key !== repo)
    if (value) repos.push(repo)
    muted.Set({ repos })
  }
  /** @param {Health} health */
  function cleanup(health) {
    dismiss(health.repo)
    draft(health)
  }
  /** @param {Health} health */
  function remind(health) {
    const { repo } = health
    if (muted.Get().repos.includes(repo)) return
    const now = System.Now()
    const { list } = shown.Get()
    if (list.some((item) => item.repo === repo && now - item.at < 86400000)) return
    shown.Set({ list: [...list.filter((item) => item.repo !== repo), { repo, at: now }].slice(-100) })
    dismiss(repo)
    handles.set(
      repo,
      Toast.Show({
        title: `Git maintenance suggested for ${health.name}`,
        description: health.issues
          .map(({ kind, count }) => {
            const key = `maintenance.issue.${kind}` + (count === undefined ? "" : count === 1 ? ".one" : ".other")
            return (text[key] || kind).replace("{{count}}", String(count))
          })
          .join(" · "),
        persistent: true,
        actions: [
          { label: "Review", run: () => open() },
          { label: "Mute", run: () => mute(repo, true) },
        ],
      }),
    )
  }
  async function check(fresh = false) {
    if (isDisposed() || !Server.IsLive()) return
    const settings = options.Get()
    if (!settings.enabled) return
    if (loading) {
      queued ||= fresh
      return
    }
    const hidden = data.prefs.options().hidden
    const directories = Array.from(data.git.keys()).filter((path) => !hidden.has(path))
    if (!directories.length) return
    const token = options.Version()
    loading = true
    error = ""
    changed.Fire()
    try {
      const { branches, stashes } = settings
      for (const batch of folderBatches(directories)) {
        const { repos } = await data.rpc("gitHealth", { directories: batch, branches, stashes, fresh })
        if (token !== options.Version() || isDisposed()) return
        for (const health of repos) {
          if (!health.issues.length) {
            dismiss(health.repo)
            findings.delete(health.repo)
          } else {
            findings.set(health.repo, health)
            if (!Dialog.IsOpen("maintenance")) remind(health)
          }
        }
      }
    } catch {
      error = "Could not check repository health."
    } finally {
      loading = false
      if (!disposed) {
        changed.Fire()
        if (queued) {
          queued = false
          void check(true)
        }
      }
    }
  }
  function open() {
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    Dialog.Open("maintenance")
    void check(true)
  }
  options.Changed.Connect(() => {
    for (const repo of handles.keys()) dismiss(repo)
    findings.clear()
    if (options.Get().enabled) void check(true)
    changed.Fire()
  })
  muted.Changed.Connect(() => {
    for (const repo of muted.Get().repos) dismiss(repo)
    changed.Fire()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    for (const repo of handles.keys()) dismiss(repo)
  })
  /** @param {"branches"|"stashes"} field @param {number[]} choices */
  function limit(field, choices) {
    const current = options.Get()[field]
    const amounts = choices.includes(current) ? choices : [current, ...choices]
    return ui.select({
      key: "loom-limit-" + field,
      label: field === "branches" ? "Branch limit" : "Stash limit",
      value: String(current),
      options: amounts.map((amount) => ({ value: String(amount), label: String(amount) })),
      onChange: ({ value }) => {
        if (choices.includes(Number(value))) options.Set({ ...options.Get(), [field]: Number(value) })
      },
    })
  }
  function render() {
    changed.Version()
    const { enabled } = options.Get()
    const quiet = muted.Get().repos
    const repos = new Set([...findings.keys(), ...quiet])
    const parts = [
      ui.text("Repository maintenance", { size: 16, weight: "semibold" }),
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.text("Suggest maintenance at most once a day per repository", { size: 13, grow: 1, minW: 0, wrap: true }),
        ui.switch({
          key: "loom-health-enabled",
          label: "Suggest repository maintenance",
          checked: enabled,
          onChange: () => options.Set({ ...options.Get(), enabled: !enabled }),
        }),
      ]),
    ]
    if (enabled) {
      parts.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.text("Branch limit", { size: 13 }),
          limit("branches", [100, 300, 1000]),
          ui.text("Stash limit", { size: 13 }),
          limit("stashes", [20, 50, 200]),
          buttons.button({
            key: "loom-health-refresh",
            text: "Check now",
            size: "small",
            busy: loading,
            onPress: () => void check(true),
          }),
        ]),
      )
      if (error) parts.push(ui.text(error, { size: 13, color: "status-warning" }))
      else if (!repos.size && !loading)
        parts.push(ui.text("No maintenance suggestions.", { size: 13, color: "text-muted" }))
      for (const repo of repos) {
        const health = findings.get(repo)
        const off = quiet.includes(repo)
        parts.push(
          ui.row({ gap: 5, w: "full", align: "center", mt: 8, wrap: true }, [
            ui.text(health?.name || repo, {
              size: 14,
              weight: "semibold",
              truncate: true,
              help: repo,
              grow: 1,
              minW: 0,
            }),
            ...(health
              ? [
                  ui.button({
                    key: "loom-clean-" + repo,
                    text: "Clean up in new session",
                    size: "small",
                    variant: "neutral",
                    onPress: () => cleanup(health),
                  }),
                ]
              : []),
            ui.button({
              key: "loom-mute-" + repo,
              text: off ? "Unmute" : "Mute",
              size: "small",
              variant: "ghost",
              onPress: () => mute(repo, !off),
            }),
          ]),
        )
        if (health) parts.push(ui.text(health.details, { w: "full", size: 12, wrap: true, color: "text-muted" }))
      }
    }
    return reports.frame({ key: "loom-maintenance-list", w: "full", h: "full", scrollY: true, gap: 9, pad: 16 }, parts)
  }
  ctx.AddDialog({ id: "maintenance", title: "Repository maintenance", size: "large", render })
  addSetting(ctx, {
    id: "repo-maintenance",
    title: "Repository maintenance",
    render: () => ui.button({ text: "Review repositories", size: "small", variant: "neutral", onPress: open }),
  })
  ctx.AddCommand({ id: "repo-maintenance", title: "Loom: Repository maintenance", run: open })
  return { open, check }
}
module.exports = { installMaintenance }
