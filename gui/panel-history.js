const { savedValue } = require("./stores")

/** @typedef {{session:string,ids:string[],selected?:string}} PanelStrip */
/** @param {string} id */
function panelRoute(id) {
  if (id === "changes" || id === "prs" || id === "pr") return { panel: id }
  const match = /^(pr|changes)\/([A-Za-z0-9][\w-]*)\/([\w.-]+)\/([1-9]\d*)$/.exec(id)
  if (!match || match[3] === "." || match[3] === ".." || !Number.isSafeInteger(Number(match[4]))) return
  return { panel: match[1], instance: id, repo: match[2] + "/" + match[3], number: Number(match[4]) }
}
/** @param {import("./pr-dashboard-model").Ref} ref */
function diffInstance(ref) {
  return `changes/${ref.repo.toLowerCase()}/${ref.number}`
}
/** @param {PanelStrip} strip @param {{session:string,repo:string,number:number}[]} targets */
function restoreTarget(strip, targets) {
  if (!strip.ids.includes("pr")) return strip
  const target = targets.find((t) => t.session === strip.session)
  if (!target) return strip
  const id = `pr/${target.repo.toLowerCase()}/${target.number}`
  if (!panelRoute(id)?.repo) return strip
  return {
    ...strip,
    ids: strip.ids.map((item) => (item === "pr" ? id : item)),
    selected: strip.selected === "pr" ? id : strip.selected,
  }
}
/** @param {LayoutService} layout @param {import("./pr-dashboard-model").Ref} ref @param {string} [sessionId] */
function openReviewPanels(layout, ref, sessionId) {
  layout.OpenPanel("pr", { instance: `pr/${ref.repo.toLowerCase()}/${ref.number}`, sessionId })
  layout.OpenPanel("pr", { instance: diffInstance(ref), sessionId, mode: "append", background: true })
}

/** @param {WindowContext} ctx @param {Set<string>} registered */
function installPanelHistory(ctx, registered) {
  const { Layout, Tabs, Store, Sessions } = ctx.services
  const saved = savedValue(Store, "closedPanels", { list: /** @type {PanelStrip[]} */ ([]) })
  const targets = savedValue(Store, "prTabs", {
    list: /** @type {{session:string,repo:string,number:number}[]} */ ([]),
  })
  const prefix = ctx.id + ":"
  /** @type {Map<string,PanelStrip>} */
  const known = new Map()
  const sessions = () => new Set(Tabs.List().flatMap((t) => (t.server === "local" && t.sessionId ? [t.sessionId] : [])))
  /** @param {string} session */
  function observe(session) {
    const ids = Layout.StoredPanels(session)
      .filter((id) => id.startsWith(prefix))
      .map((id) => id.slice(prefix.length))
      .filter((id) => panelRoute(id))
    if (!ids.length) return known.delete(session)
    const selected = ids.find((id) => Layout.PanelState(id, session) === "visible")
    known.set(session, { session, ids, selected })
  }
  function restore() {
    const here = Sessions.Routed()
    if (!here || here.serverId !== "local") return
    const list = saved.Get().list
    const original = list.find((item) => item.session === here.id)
    if (!original) return
    const row = restoreTarget(original, targets.Get().list)
    const present = new Set(Layout.StoredPanels(here.id))
    /** @type {string[]} */
    const remaining = []
    let restored = false
    for (const id of new Set(row.ids)) {
      const route = panelRoute(id)
      if (!route || !registered.has(route.panel)) {
        remaining.push(id)
        continue
      }
      restored = true
      if (!present.has(prefix + id)) {
        Layout.OpenPanel(route.instance && registered.has("pr") ? "pr" : route.panel, {
          sessionId: here.id,
          instance: route.instance,
          mode: "append",
          background: true,
        })
      }
    }
    if (!restored) return
    if (row.selected && row.ids.includes(row.selected) && !remaining.includes(row.selected) && !present.size) {
      const route = panelRoute(row.selected)
      if (route)
        Layout.OpenPanel(route.instance && registered.has("pr") ? "pr" : route.panel, {
          sessionId: here.id,
          instance: route.instance,
          mode: "select",
          background: true,
        })
    }
    saved.Set({
      list: list.flatMap((item) => (item !== original ? [item] : remaining.length ? [{ ...row, ids: remaining }] : [])),
    })
  }
  function sync() {
    const open = sessions()
    /** @type {PanelStrip[]} */
    const closed = []
    for (const [session, strip] of known) {
      if (open.has(session)) continue
      known.delete(session)
      closed.push(strip)
    }
    if (closed.length) {
      const list = saved.Get().list
      for (const item of closed) {
        const previous = list.find((row) => row.session === item.session)
        if (previous) for (const id of previous.ids) if (!item.ids.includes(id)) item.ids.push(id)
      }
      saved.Set({
        list: [...list.filter((row) => !closed.some((item) => item.session === row.session)), ...closed].slice(-400),
      })
    }
    restore()
  }
  /** @type {TaskHandle|undefined} */
  let job
  function schedule() {
    if (!job)
      job = task.defer(() => {
        job = undefined
        sync()
      })
  }
  Tabs.Changed.Connect(schedule)
  Sessions.RoutedChanged.Connect(schedule)
  ctx.Disposing.Connect(() => job?.cancel())
  schedule()
  /** @param {string} session */
  function changed(session) {
    if (sessions().has(session)) observe(session)
  }
  return { changed }
}
module.exports = { installPanelHistory, panelRoute, diffInstance, openReviewPanels, restoreTarget }
