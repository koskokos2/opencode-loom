const ui = require("@opencode/ui")
const { priorities, statusInput } = require("./git-model")
const setup = "git config --local core.fsmonitor true"

/** @param {WindowContext} ctx @param {TreeData} data */
function installWatcher(ctx, data) {
  const { Dialog, System, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const editor = ctx.CreateEditor()
  /** @type {RpcResults["gitInfo"]|undefined} */
  let info
  /** @type {Map<string,import("../src/rpc/git-types").GitCheck>} */
  const checks = new Map()
  let generation = 0
  let loading = false
  let error = ""
  function clear() {
    generation++
    loading = false
    checks.clear()
    info = undefined
    error = ""
  }
  ctx.Disposing.Connect(clear)
  function active() {
    const s = Sessions.Routed()
    return priorities(data.index.list(), s?.serverId === "local" ? s.directory : "", System.Now())
  }
  function directories() {
    const hidden = data.prefs.options().hidden
    const ranks = active()
    return data
      .groups()
      .groups.map((g) => g.path)
      .filter((path) => path && !hidden.has(path))
      .sort((a, b) => (ranks.get(b) || 0) - (ranks.get(a) || 0))
  }
  async function refresh() {
    if (loading) return
    const token = ++generation
    loading = true
    error = ""
    changed.Fire()
    try {
      const result = await data.rpc("gitInfo", {})
      if (token !== generation) return
      info = result
      const paths = directories()
      const ranks = active()
      for (let i = 0; i < paths.length; i += 100) {
        const batch = paths.slice(i, i + 100)
        const status = await data.rpc("gitState", {
          ...statusInput(batch, ranks, data.prs, true),
          refreshWatcher: true,
        })
        if (token !== generation) return
        for (const check of status.checks || []) checks.set(check.directory, check)
        changed.Fire()
      }
    } catch {
      if (token === generation) error = "Could not refresh Git diagnostics."
    } finally {
      if (token === generation) {
        loading = false
        changed.Fire()
      }
    }
  }
  /** @param {string} [path] */
  function open(path = "") {
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    clear()
    editor.SetText(path)
    Dialog.Open("git-status")
    void refresh()
  }
  function render() {
    const revision = changed.Version()
    const filter = editor.Text().trim().toLowerCase()
    const paths = directories().filter((path) => path.toLowerCase().includes(filter))
    const ranks = active()
    return ui.col({ pad: 12, w: "full", h: "full", gap: 9 }, [
      ui.row({ gap: 8, align: "center" }, [
        ui.icon("branch", { size: 16, color: "icon-base" }),
        ui.text("Git status", { weight: "semibold", size: 16 }),
      ]),
      ui.text(
        [info?.version, info?.executable].filter(Boolean).join(" · ") ||
          (loading ? "Checking Git…" : "Git unavailable"),
        { size: 13, truncate: true },
      ),
      ui.text(
        "While focused, Loom checks the current folder every 10 seconds, active folders every 20 seconds and other folders every minute.",
        { size: 13, wrap: true, w: "full", color: "text-muted" },
      ),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.field({
          editor,
          key: "loom-watcher-filter",
          grow: 1,
          minW: 0,
          clearable: true,
          placeholder: "Find a folder",
        }),
        ui.button({
          text: loading ? "Refreshing…" : "Refresh now",
          key: "loom-watcher-refresh",
          size: "small",
          disabled: loading,
          onPress: () => void refresh(),
        }),
      ]),
      ...(error ? [ui.text(error, { size: 13, color: "status-warning" })] : []),
      paths.length
        ? ui.virtualList({
            key: "loom-watcher-list",
            w: "full",
            grow: 1,
            minH: 0,
            count: paths.length,
            estimatedRowHeight: 56,
            version: JSON.stringify([revision, data.generation(), filter]),
            rowKey: (i) => paths[i],
            renderRow: (i) => {
              const path = paths[i]
              const check = checks.get(path)
              const watcher = check?.watcher
              const rank = ranks.get(path)
              const detail = check
                ? [
                    `${check.durationMs} ms`,
                    rank === 3 ? "Current" : rank ? "Active" : "Idle",
                    watcher ? `Watcher: ${watcher.config} · ${watcher.daemon}` : "No Git status",
                  ].join(" · ")
                : "Checking…"
              return ui.col({ w: "full", h: 56, gap: 4, pad: 6 }, [
                ui.text(path, { size: 13, weight: "medium", truncate: true, help: path }),
                ui.text(detail, { size: 12, truncate: true, color: "text-muted", help: detail }),
              ])
            },
          })
        : ui.text("No folders found", { size: 13 }),
      ui.text("Built-in file watcher", { size: 14, weight: "semibold" }),
      ui.text(
        info?.watcherSupported
          ? "Run this command in the worktree to enable Git’s built-in watcher. Check for an existing hook first."
          : "Git did not report built-in watcher support.",
        { size: 13, w: "full", wrap: true },
      ),
      ...(info?.watcherSupported
        ? [
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.text(setup, { size: 13, grow: 1, minW: 0, truncate: true }),
              ui.button({
                text: "Copy watcher command",
                size: "small",
                variant: "ghost",
                onPress: () => System.CopyText(setup),
              }),
            ]),
          ]
        : []),
    ])
  }
  ctx.AddDialog({ id: "git-status", title: "Git status", size: "large", render, onDismiss: clear })
  ctx.AddCommand({ id: "git-status", title: "Loom: Git status and setup", run: () => open() })
  ctx.AddSetting({
    id: "git-file-watcher",
    title: "Git status",
    render: () =>
      ui.button({
        key: "loom-git-setup",
        text: "Status and setup",
        size: "small",
        variant: "neutral",
        onPress: () => open(),
      }),
  })
  return open
}
module.exports = { installWatcher }
