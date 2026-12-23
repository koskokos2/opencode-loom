const { busyButtons } = require("./busy-buttons")
const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { priorities, statusInput } = require("./git-model")
const { addSetting } = require("./settings-page")
const setup = "git config --local core.fsmonitor true"
const cache = "git config --local core.untrackedCache true"
/** @typedef {import("../src/rpc/git-types").GitCheck} GitCheck */

/** @param {string} text @param {string} [detail] @param {number} [size] */
function column(text, detail, size = 1) {
  return ui.col({ w: 0, grow: size, minW: 0, gap: 4 }, [
    ui.text(text, { w: "full", size: 12, weight: "medium", truncate: true, help: text }),
    ...(detail ? [ui.text(detail, { w: "full", size: 11.5, color: "text-muted", truncate: true, help: detail })] : []),
  ])
}
/** @param {string} path @param {GitCheck|undefined} check @param {number} rank @param {boolean} running @param {boolean} loading @param {I18nService} i18n */
function folderRow(path, check, rank, running, loading, i18n) {
  const watcher = check?.watcher
  const config = { hook: "External hook", configured: "Configured", off: "Off", unavailable: "Unavailable" }
  const daemon = {
    running: "Running",
    stopped: "Not running",
    unsupported: "Unsupported",
    incompatible: "Incompatible",
    unavailable: "Unknown",
  }
  const state = rank === 3 ? "Current session" : running ? "Agent running" : rank ? "Recent session" : "Idle"
  return ui.row({ w: "full", h: 56, px: 6, gap: 8, align: "center" }, [
    ui.box({ pin: { top: 0, left: 6, right: 6 }, h: 1, fill: "border-weak" }, []),
    column(path.split("/").pop() || path, path, 1.6),
    column(rank === 3 ? "10s" : rank ? "20s" : "60s", state),
    column(
      check ? `${check.durationMs} ms` : loading ? "Checking…" : "Not checked yet",
      check?.checkedAt ? i18n.Date(check.checkedAt, "time") : undefined,
    ),
    column(
      watcher ? config[watcher.config] : check ? "Check failed" : "—",
      watcher
        ? [daemon[watcher.daemon], watcher.scope && `${watcher.scope} config`].filter(Boolean).join(" · ")
        : undefined,
      1.4,
    ),
  ])
}

/** @param {WindowContext} ctx @param {boolean} supported @param {ReturnType<typeof scrollFades>} info */
function optimizations(ctx, supported, info) {
  /** @param {string} command @param {string} label */
  const copy = (command, label) =>
    ui.row({ w: "full", gap: 6, align: "center" }, [
      ui.text(command, { size: 12, mono: true, grow: 1, minW: 0, truncate: true, help: command }),
      ui.button({ text: label, size: "small", variant: "ghost", onPress: () => ctx.services.System.CopyText(command) }),
    ])
  /** @param {string} text */
  const note = (text) => ui.text(text, { size: 13, w: "full", color: "text-muted", wrap: true })
  return info.frame({ key: "loom-optimization-list", w: "full", gap: 6, scrollY: true, maxH: 225 }, [
    ui.text("Built-in file watcher", { size: 14, weight: "semibold" }),
    ...(supported
      ? [
          note(
            "Check for an existing hook first. Run this in the main checkout, then run git status in the worktree to start the watcher.",
          ),
          copy(setup, "Copy watcher command"),
        ]
      : [note("Git did not report built-in watcher support.")]),
    ui.text("Untracked-file cache", { size: 14, weight: "semibold" }),
    note(
      "Git can skip unchanged directories when looking for untracked files. Run git status afterward to initialize the cache.",
    ),
    copy(cache, "Copy untracked-cache command"),
  ])
}

/** @param {WindowContext} ctx @param {TreeData} data */
function installWatcher(ctx, data) {
  const folderList = scrollFades(ctx)
  const hints = scrollFades(ctx)
  const { Dialog, System, Sessions } = ctx.services
  let expanded = false
  const changed = ctx.CreateSignal()
  const buttons = busyButtons(() => changed.Fire())
  const editor = ctx.CreateEditor()
  /** @type {RpcResults["gitInfo"]|undefined} */
  let info
  /** @type {Map<string,GitCheck>} */
  const checks = new Map()
  let generation = 0
  let loading = false
  let error = ""
  function clear() {
    generation++
    loading = false
    checks.clear()
    expanded = false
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
    const folders = directories()
    const paths = folders.filter((path) => path.toLowerCase().includes(filter))
    const ranks = active()
    const busy = new Set(
      data.index
        .list()
        .filter((s) => s.busy || s.status === "busy")
        .map((s) => s.directory),
    )
    const count = folders.filter((path) => ranks.has(path)).length
    return ui.col({ pad: 16, w: "full", h: "full", gap: 9 }, [
      ui.row({ gap: 8, align: "center" }, [
        ui.icon("branch", { size: 16, color: "icon-base" }),
        ui.text("Git status", { weight: "semibold", size: 16 }),
        ui.box({ grow: 1 }, []),
        ui.text(`${count} active · ${folders.length - count} idle`, { size: 12, color: "text-muted" }),
      ]),
      ui.row({ w: "full", align: "center", gap: 12 }, [
        ui.text(
          [info?.version, info?.executable].filter(Boolean).join(" · ") ||
            (loading ? "Checking Git…" : "Git unavailable"),
          { size: 13, truncate: true, grow: 1, minW: 0, help: info?.executable },
        ),
        ui.text(
          `Built-in watcher: ${!info ? "—" : info.watcherSupported ? "Supported" : "Unsupported by this build"}`,
          { size: 12, color: "text-muted" },
        ),
      ]),
      ui.text(
        "While its window is visible, Loom checks the current folder every 10 seconds, active folders every 20 seconds and other folders every minute.",
        { size: 13, wrap: true, w: "full", color: "text-muted" },
      ),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.field({
          editor,
          key: "loom-watcher-filter",
          grow: 1,
          minW: 0,
          clearable: true,
          placeholder: "Filter folders",
        }),
        buttons.button({
          text: "Refresh now",
          key: "loom-watcher-refresh",
          size: "small",
          busy: loading,
          onPress: () => void refresh(),
        }),
      ]),
      ...(error ? [ui.text(error, { size: 13, color: "status-warning" })] : []),
      ...(paths.length
        ? [
            ui.row({ w: "full", px: 6, gap: 8 }, [
              column("Folder", undefined, 1.6),
              column("Loom refresh"),
              column("Last Git check"),
              column("Watcher", undefined, 1.4),
            ]),
          ]
        : []),
      paths.length
        ? folderList.list({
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
              return folderRow(path, check, ranks.get(path) || 0, busy.has(path), loading, ctx.services.I18n)
            },
          })
        : ui.text(filter ? "No folders match your search." : "No folders to check yet.", { size: 13 }),
      ui.row({ w: "full", ml: -9 }, [
        ui.button({
          key: "loom-git-optimizations",
          text: "Optional Git optimizations",
          size: "small",
          variant: "ghost-muted",
          icon: expanded ? "chevron-down" : "chevron-right",
          onPress: () => {
            expanded = !expanded
            changed.Fire()
          },
        }),
      ]),
      ...(expanded ? [optimizations(ctx, !!info?.watcherSupported, hints)] : []),
    ])
  }
  ctx.AddDialog({ id: "git-status", title: "Git status", size: "large", render, onDismiss: clear })
  ctx.AddCommand({ id: "git-status", title: "Loom: Git status and setup", run: () => open() })
  addSetting(ctx, {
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
