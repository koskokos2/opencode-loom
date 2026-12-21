const { savedValue } = require("./stores")
const { panelRoute } = require("./panel-history")
/** @param {Binding} binding */
function prView(binding) {
  const route = panelRoute(binding.tab)
  return route?.panel === "changes" && route.repo && route.number
    ? `pr:${route.repo.toLowerCase()}#${route.number}`
    : undefined
}

/** @typedef {import("../src/changes-panel/page-state").PageSpot} Spot */
/** @typedef {import("../src/changes-panel/page-state").PagePrefs} Prefs */
/** @typedef {import("../src/changes-panel/page-state").PageView} Mode */
/** @typedef {import("./changes-embed").Binding} Binding */
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function record(value) {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
/** @param {unknown} value @returns {value is Mode["mode"]} */
function work(value) {
  return value === "all" || value === "staged" || value === "unstaged"
}
/** @param {unknown} value */
function commit(value) {
  return typeof value === "string" && /^(?:all|[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
}
/** @param {unknown} value @returns {Mode|undefined} */
function mode(value) {
  if (!record(value) || !work(value.mode)) return
  return {
    mode: value.mode,
    commit: typeof value.commit === "string" && commit(value.commit) ? value.commit : undefined,
    ...(value.turn === true && !value.commit ? { turn: true } : {}),
  }
}
/** @param {unknown} value @param {string} [pr] @returns {Spot|undefined} */
function spot(value, pr) {
  if (!record(value)) return
  const { view, top, offset, path, line, lineOffset } = value
  if (
    typeof view !== "string" ||
    !(pr
      ? view === pr
      : work(view) || view === "turn" || view === "commits" || (view.startsWith("commit:") && commit(view.slice(7))))
  )
    return
  if (
    typeof top !== "number" ||
    typeof offset !== "number" ||
    !Number.isFinite(top) ||
    !Number.isFinite(offset) ||
    top < 0
  )
    return
  /** @type {Spot} */
  const result = { view, top, offset }
  if (typeof path === "string" && path.length <= 4096) result.path = path
  if (
    record(line) &&
    typeof lineOffset === "number" &&
    Number.isFinite(lineOffset) &&
    (line.kind === "add" || line.kind === "del" || line.kind === "context") &&
    typeof line.hash === "number" &&
    Number.isInteger(line.hash)
  ) {
    result.lineOffset = lineOffset
    result.line = { kind: line.kind, hash: line.hash }
    if (typeof line.old === "number" && Number.isSafeInteger(line.old)) result.line.old = line.old
    if (typeof line.new === "number" && Number.isSafeInteger(line.new)) result.line.new = line.new
  }
  return result
}
/** @param {WindowContext} ctx */
function changesState(ctx) {
  const { Store } = ctx.services
  const prefs = savedValue(Store, "changesPrefs", { layout: "unified", wrap: false, ignoreWhitespace: false })
  const context = savedValue(Store, "changesContext", { lines: 3 })
  const files = savedValue(Store, "changesView", { files: true })
  const commitBox = savedValue(Store, "changesCommit", { open: true, docked: true })
  const polish = savedValue(Store, "polishButton", { enabled: true })
  const width = savedValue(Store, "changesTree", { width: 0 })
  const image = savedValue(Store, "changesImage", { mode: "side" })
  const modes = Store.Value("changesModes", { list: /** @type {Record<string,unknown>[]} */ ([]) })
  const scroll = Store.Value("changesScroll", { list: /** @type {Record<string,unknown>[]} */ ([]) })
  /** @param {typeof modes} store */
  function list(store) {
    /** @type {unknown} */
    const raw = store.Get()
    return record(raw) && Array.isArray(raw.list) ? raw.list.filter(record) : []
  }
  /** @param {Binding} binding */
  const key = ({ sessionId, directory }) => sessionId + "\n" + directory
  /** @param {unknown} value */
  const lines = (value) => typeof value === "number" && [0, 1, 3, 6, 12, 25, 50].includes(value)
  /** @param {unknown} value */
  const size = (value) =>
    typeof value === "number" && Number.isInteger(value) && (value === 0 || (value >= 200 && value <= 10000))
  /** @returns {Prefs} */
  function settings() {
    const { layout, wrap, ignoreWhitespace } = prefs.Get()
    const picture = image.Get().mode
    return {
      layout: layout === "split" ? "split" : "unified",
      wrap,
      ignoreWhitespace,
      files: files.Get().files,
      list: commitBox.Get().open,
      dock: commitBox.Get().docked,
      polish: polish.Get().enabled,
      width: size(width.Get().width) ? width.Get().width : 0,
      lines: lines(context.Get().lines) ? context.Get().lines : 3,
      image: picture === "onion" || picture === "swipe" ? picture : "side",
    }
  }
  /** @param {Binding} binding */
  function initial(binding) {
    const row = list(scroll).find((r) => r.key === key(binding))
    const pr = prView(binding)
    // Older versions kept one mode per session, without a directory.
    const view = pr
      ? undefined
      : mode(
          list(modes).find(
            (r) => r.session === binding.sessionId && (r.directory === undefined || r.directory === binding.directory),
          ),
        )
    const spots = Array.isArray(row?.views) ? row.views.flatMap((v) => spot(v, pr) ?? []) : []
    return { prefs: settings(), spots, view }
  }
  /** @param {Binding} binding @param {Record<string,unknown>} message */
  function update(binding, message) {
    const { field, value } = message
    if (field === "view") {
      if (binding.tab !== "changes") return
      const next = mode(value)
      if (!next) return
      const { sessionId: session, directory } = binding
      const rows = list(modes).filter(
        (r) => r.session !== session || (r.directory !== undefined && r.directory !== directory),
      )
      modes.Set({
        list: [...rows, { session, directory, mode: next.mode, commit: next.commit || "", turn: !!next.turn }].slice(
          -100,
        ),
      })
    } else if (field === "scroll") {
      const next = spot(value, prView(binding))
      if (!next) return
      const id = key(binding)
      const rows = list(scroll)
      const saved = rows.find((r) => r.key === id)?.views
      const views = Array.isArray(saved) ? saved.filter((r) => record(r) && r.view !== next.view) : []
      views.push(next)
      const { view, ...position } = next
      const row = { key: id, ...position, views: views.slice(-32) }
      scroll.Set({ list: [...rows.filter((r) => r.key !== id), row].slice(-100) })
    } else if ((field === "list" || field === "dock") && typeof value === "boolean")
      commitBox.Set({ ...commitBox.Get(), [field === "list" ? "open" : "docked"]: value })
    else if (field === "files" && typeof value === "boolean") files.Set({ files: value })
    else if (field === "width" && typeof value === "number" && size(value)) width.Set({ width: value })
    else if (field === "lines" && typeof value === "number" && lines(value)) context.Set({ lines: value })
    else if (field === "image" && (value === "swipe" || value === "side" || value === "onion"))
      image.Set({ mode: value })
    else if (field === "layout" && (value === "unified" || value === "split"))
      prefs.Set({ ...prefs.Get(), layout: value })
    else if ((field === "wrap" || field === "ignoreWhitespace") && typeof value === "boolean")
      prefs.Set({ ...prefs.Get(), [field]: value })
  }
  return { initial, update }
}
module.exports = { changesState }
