const ui = require("@opencode/ui")
const { scrollFades } = require("./scroll-fades")
const { savedValue } = require("./stores")
const { changes, previous, remember, snapshot } = require("./checkpoint-model")
const { githubLink } = require("./palette-model")

/** @typedef {import("./checkpoint-model").Point} Point */
/** @typedef {import("./checkpoint-model").Visit} Visit */
/** @typedef {import("./checkpoint-model").Review} Review */
/** @typedef {{visit?:Visit,review?:Review,old?:Point,point?:Point,pr?:BranchPr,error?:string,range?:RpcResults["gitRangeFiles"],log?:RpcResults["gitCommits"],file?:string,patch?:string,limit:number}} Comparison */

/** @param {WindowContext} ctx @param {TreeData} data @param {(pr:BranchPr)=>void} openPr */
function installCheckpoints(ctx, data, openPr) {
  const changesList = scrollFades(ctx)
  const { Store, Dialog, Sessions, System, Tabs, Server, I18n } = ctx.services
  /** @type {StoreValue<{list:Point[]}>} */
  const store = savedValue(Store, "checkpoints", { list: [] })
  const changed = ctx.CreateSignal()
  const now = () => Math.floor(System.Now())
  function current() {
    const s = Sessions.Routed()
    if (s?.serverId === "local" && s.directory) return { id: s.id, directory: s.directory }
  }
  /** @param {Point} point */
  function save(point) {
    const { list } = store.Get()
    const old = previous(list, point)
    if (old?.id === point.id && old.at > point.at) return
    store.Set({ list: remember(list, point) })
  }
  let last = current()
  Sessions.RoutedChanged.Connect(() => {
    const leaving = last
    last = current()
    if (!leaving || (last?.id === leaving.id && last.directory === leaving.directory)) return
    // Freeze the last observed state. A Git read here could include an edit
    // made after switching, or return after a newer manual checkpoint.
    const state = data.git.get(leaving.directory)
    if (Server.IsLive() && state?.head && data.checked(state))
      save(snapshot(leaving, now(), state, data.prs.get(leaving.directory)))
  })

  /** @type {Comparison|undefined} */
  let active
  function clear() {
    active = undefined
  }
  ctx.Disposing.Connect(clear)
  /** @param {Comparison} view */
  async function load(view) {
    const { visit, review, old } = view
    if (!visit) return
    const { directory } = visit
    try {
      const state = review
        ? undefined
        : (await data.rpc("gitState", { directories: [directory], fresh: true })).states.find(
            (s) => s.directory === directory,
          )
      if (active !== view) return
      if (!review && !state) throw new Error()
      const branch = data.prs.get(directory)
      view.pr = review?.pr ?? (state?.branch === branch?.branch ? branch : undefined)
      const point = snapshot(visit, now(), state, view.pr, review)
      view.point = point
      changed.Fire()
      if (!old?.head || !point.head || old.head === point.head) return
      if (!directory) throw new Error()
      const [range, log] = await Promise.all([
        data.rpc("gitRangeFiles", { directory, from: old.head, to: point.head }),
        data.rpc("gitCommits", { directory, baseSha: old.head, head: point.head }),
      ])
      if (active !== view) return
      view.range = range
      view.log = log
    } catch {
      view.error = view.point
        ? "The saved revision isn’t available in this checkout."
        : "Could not read Git status for this worktree."
    }
    if (active === view) changed.Fire()
  }
  /** @param {Visit} [visit] @param {Review} [review] */
  function open(visit = current(), review) {
    const old = visit && previous(store.Get().list, visit)
    active = { visit, review, old, limit: 50 }
    if (Dialog.IsOpen("switcher")) Dialog.Close()
    if (!Dialog.IsOpen("since")) Dialog.Open("since")
    changed.Fire()
    void load(active)
  }
  /** @param {Comparison} view @param {import("../src/rpc/git-types").ChangedFile} file */
  async function toggle(view, file) {
    const { point, old } = view
    if (!old || !point || active !== view) return
    view.file = view.file === file.path ? undefined : file.path
    view.patch = undefined
    changed.Fire()
    if (!view.file) return
    try {
      const diff = await data.rpc("gitFileDiff", {
        directory: point.directory,
        from: old.head,
        to: point.head,
        mode: "range",
        untracked: false,
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      })
      if (active !== view || view.file !== file.path) return
      view.patch = diff.tooLarge
        ? "File too large to preview."
        : diff.binary
          ? "Binary file."
          : diff.patch || "No text diff available."
    } catch {
      if (active !== view || view.file !== file.path) return
      view.patch = "Could not load this diff."
    }
    changed.Fire()
  }
  /** @param {string} text */
  const line = (text) => ui.text(text, { w: "full", size: 13, wrap: true })
  /** @param {string} text */
  const heading = (text) => ui.text(text, { size: 14, weight: "semibold", mt: 6, truncate: true, help: text })
  /** @param {Comparison} view */
  function committed(view) {
    const { range, log, old, point } = view
    if (!old || !point) return [line("Save a starting point to compare against next time.")]
    if (!old.head || !point.head) return [line("Both revisions are needed for a committed diff.")]
    if (old.head === point.head) return [line("No new commits")]
    const rows = [line(`${old.head.slice(0, 8)} → ${point.head.slice(0, 8)}`)]
    if (!range || !log) return view.error ? rows : [...rows, line("Comparing commits…")]
    if (!log.from) rows.push(line("No common base available · comparing snapshots"))
    else if (log.from !== old.head) rows.push(line("History diverged · comparing the two snapshots"))
    else {
      rows.push(heading(`New commits · ${log.commits.length}`))
      for (const c of log.commits) rows.push(line(`${c.sha.slice(0, 7)}  ${c.subject}`))
    }
    rows.push(heading(`Committed files · ${range.total}`))
    for (const file of range.files.slice(0, view.limit)) {
      const expanded = file.path === view.file
      rows.push(
        ui.button({
          key: "loom-since-file-" + file.path,
          text: `${expanded ? "−" : "+"}  ${file.path}   +${file.stagedAdded} −${file.stagedDeleted}`,
          w: "full",
          size: "small",
          variant: "ghost",
          help: file.path,
          onPress: () => void toggle(view, file),
        }),
      )
      if (expanded)
        rows.push(
          view.patch
            ? ui.code({ key: "loom-since-patch", language: "diff", content: view.patch, w: "full", wrap: true })
            : line("Loading diff…"),
        )
    }
    if (range.files.length > view.limit)
      rows.push(
        ui.button({
          key: "loom-since-more",
          text: `Show ${Math.min(50, range.files.length - view.limit)} more files`,
          size: "small",
          variant: "ghost",
          onPress: () => {
            view.limit += 50
            changed.Fire()
          },
        }),
      )
    else if (range.total > range.files.length) rows.push(line(`Showing the first ${range.files.length} files.`))
    return rows
  }
  /** @param {Comparison} view */
  function others(view) {
    const seen = new Set([view.visit?.directory])
    const hidden = data.prefs.options().hidden
    const rows = []
    for (const p of store.Get().list) {
      if (p.id.startsWith("pr:") || seen.has(p.directory) || hidden.has(p.directory)) continue
      const state = data.git.get(p.directory)
      if (!state) continue
      seen.add(p.directory)
      const point = snapshot(p, now(), state, data.prs.get(p.directory))
      const detail = [
        p.head !== point.head && "Head changed",
        ...changes(p, point),
        p.changes !== point.changes && `Working copy · ${p.changes} → ${point.changes}`,
      ]
        .filter(Boolean)
        .join(" · ")
      rows.push(
        ui.button({
          key: "loom-since-other-" + p.directory,
          text: `${nameOf(p.directory)} · ${detail || I18n.Date(p.at, "monthDayTime")}`,
          help: p.directory,
          variant: "ghost",
          size: "small",
          onPress: () => open({ id: p.id, directory: p.directory }),
        }),
      )
    }
    return rows.length ? [heading("Other worktrees"), ...rows] : []
  }
  function render() {
    changed.Version()
    data.groups()
    const view = active
    if (!view) return line("Open a session in a Git worktree to start tracking changes.")
    const { visit, old, point, review, pr, error } = view
    const rows = []
    const buttons = []
    if (visit) {
      const title = review ? `${review.pr.repo} #${review.pr.number}` : nameOf(visit.directory)
      rows.push(heading([title, old && I18n.Date(old.at, "monthDayYearTime")].filter(Boolean).join(" · ")))
    }
    if (error) rows.push(ui.text(error, { size: 13, color: "status-warning", wrap: true, w: "full" }))
    if (visit && !point && !error) rows.push(line("Reading Git status…"))
    if (point) {
      if (!review)
        rows.push(
          ui.button({
            key: "loom-since-working",
            text: `Working copy · ${old?.changes ?? point.changes} → ${point.changes} changed ${point.changes === 1 ? "file" : "files"}`,
            size: "small",
            variant: "ghost",
            onPress: () => {
              clear()
              Dialog.Close()
              void data.changes.working(point.directory)
            },
          }),
        )
      if (old) for (const text of changes(old, point, data.agents.observed().run(point.id))) rows.push(line(text))
      if (pr && githubLink(pr))
        rows.push(
          ui.button({
            key: "loom-since-pr",
            text: `#${pr.number} · ${pr.title}`,
            variant: "ghost",
            size: "small",
            onPress: () => openPr(pr),
          }),
        )
      rows.push(...committed(view))
      if (!review && point.id && data.index.list().some((s) => s.id === point.id && s.directory === point.directory))
        buttons.push(
          ui.button({
            key: "loom-since-resume",
            text: "Resume session",
            variant: "ghost",
            onPress: () => {
              clear()
              Dialog.Close()
              Tabs.Open({ sessionId: point.id, server: "local" })
            },
          }),
        )
      buttons.push(
        ui.button({
          key: "loom-since-save",
          text: "Save checkpoint",
          onPress: () => {
            if (active !== view) return
            save(point)
            clear()
            Dialog.Close()
          },
        }),
      )
    }
    rows.push(...others(view))
    if (!rows.length) rows.push(line("Open a session in a Git worktree to start tracking changes."))
    return ui.col({ key: "loom-since", w: "full", h: "full", pad: 12, gap: 8 }, [
      changesList.frame(
        { key: "loom-since-body-" + visit?.directory, w: "full", grow: 1, minH: 0, gap: 7, scrollY: true },
        rows,
      ),
      ui.row({ gap: 6, w: "full" }, buttons),
    ])
  }
  ctx.AddDialog({ id: "since", title: "Since I last looked", size: "large", render, onDismiss: clear })
  ctx.AddCommand({
    id: "since",
    title: "Loom: Since I last looked",
    enabled: () => !Dialog.AnyOpen(),
    run: () => open(),
  })
  return open
}
/** @param {string} path */
function nameOf(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path
}
module.exports = { installCheckpoints }
