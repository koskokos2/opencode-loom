const { onLocalConnection } = require("./server-events")
const { savedValue } = require("./stores")
const limit = 45
/** @param {TabInfo[]} tabs @param {LocalSession[]} rows @param {Set<string>} cleared @param {Set<string>} pins @param {Map<string,number>} viewed */
function disposable(tabs, rows, cleared, pins, viewed) {
  const open = tabs.filter((t) => t.server === "local" && t.sessionId)
  if (open.length <= limit) return
  const byId = new Map(rows.filter((s) => s.serverId === "local").map((s) => [s.id, s]))
  let oldest = Infinity
  let result
  for (const tab of open) {
    const id = tab.sessionId
    if (!id || tab.active || !cleared.has(tab.id) || pins.has(id) || open.some((t) => t !== tab && t.sessionId === id))
      continue
    const row = byId.get(id)
    if (!row || row.parentId || row.directory !== tab.directory || row.busy || row.background || row.status !== "idle")
      continue
    const recent = Math.max(row.updated || 0, viewed.get(id) || 0)
    if (recent < oldest) {
      oldest = recent
      result = tab
    }
  }
  return result
}
/** @param {WindowContext} ctx @param {TreeData} data */
function tabRetention(ctx, data) {
  const { Sessions, Tabs, Store, Composer, System, Server, Servers } = ctx.services
  const saved = savedValue(Store, "viewedAt", { list: /** @type {{key:string,at:number}[]} */ ([]) })
  /** @type {Set<string>} */
  const cleared = new Set()
  /** @type {Set<string>} */
  const drafts = new Set()
  let visit = "",
    typed = false,
    closing = "",
    disposed = false
  /** @type {TaskHandle|undefined} */
  let timer
  function mounted() {
    const session = Sessions.Routed()
    const tab = Tabs.List().find((t) => t.active)
    if (
      !tab ||
      session?.serverId !== "local" ||
      tab.server !== "local" ||
      session.id !== tab.sessionId ||
      session.directory !== tab.directory
    )
      return
    return tab
  }
  function reconcile() {
    timer = undefined
    if (disposed || !Server.IsLive()) return
    const tabs = Tabs.List()
    const ids = new Set(tabs.map((t) => t.id))
    for (const set of [cleared, drafts]) for (const id of set) if (!ids.has(id)) set.delete(id)
    const current = mounted()
    if (!current?.sessionId) return
    if (visit !== current.id) {
      visit = current.id
      typed = false
      cleared.delete(visit)
      const key = current.sessionId
      saved.Set({ list: [...saved.Get().list.filter((v) => v.key !== key), { key, at: System.Now() }].slice(-1000) })
    }
    if (tabs.length <= limit || !cleared.size || ids.has(closing)) return
    // A long list never loads in full. `disposable` skips the tabs whose sessions aren't in it.
    if (!data.index.ready() || data.index.error()) return
    const pins = data.pins.Get()
    const recent = new Map(saved.Get().list.map((row) => [row.key, row.at]))
    const next = disposable(
      tabs,
      data.agents.aggregate(data.index.list()),
      cleared,
      new Set([...pins.local, ...pins.global]),
      recent,
    )
    if (!next || !next.sessionId || data.agents.running.has(next.sessionId)) return
    closing = next.id
    Tabs.Close(next.id)
  }
  function schedule() {
    if (!timer && !disposed) timer = task.delay(0.3, reconcile)
  }
  function resetVisit() {
    typed = false
    visit = ""
    const tab = mounted()
    if (tab) cleared.delete(tab.id)
    schedule()
  }
  function text(/** @type {string} */ value) {
    const tab = mounted()
    if (tab) cleared.delete(tab.id)
    if (
      !tab ||
      tab.id !== visit ||
      !Composer.Active() ||
      Composer.Directory() !== tab.directory ||
      Composer.Composing() ||
      Composer.Text() !== value
    )
      return
    if (value) {
      typed = true
      drafts.add(visit)
      cleared.delete(visit)
    } else if (typed && Composer.IsEmpty()) {
      drafts.delete(visit)
      cleared.add(visit)
      typed = false
    }
  }
  Composer.TextChanged.Connect(text)
  // A note or file added after clearing the text does not fire TextChanged.
  // Rune tracks IsEmpty as a render dependency, including pending uploads.
  // Only revoke a clearance here: an empty render can also mean loading.
  ctx.AddSlot({
    at: "composer.before",
    id: "protect-draft",
    render: (_, props) => {
      if (!Composer.IsEmpty() && !props.draft) {
        const tab = mounted()
        if (tab && tab.sessionId === props.sessionId) {
          cleared.delete(tab.id)
          drafts.add(tab.id)
        }
      }
      return null
    },
  })
  Composer.Submitted.Connect((event) => {
    const tab = mounted()
    if (!tab || tab.id !== visit || tab.sessionId !== event.sessionId || Composer.Text() || !Composer.Active()) return
    typed = true
    text("")
  })
  Sessions.RoutedChanged.Connect(resetVisit)
  Tabs.Changed.Connect(() => {
    const current = Tabs.List().find((t) => t.active)
    if (current?.id !== visit) {
      typed = false
      visit = ""
      if (current) cleared.delete(current.id)
    }
    schedule()
  })
  Sessions.Changed.Connect(() => {
    if (cleared.size && Tabs.List().length > limit) schedule()
  })
  // A prompt sent as the connection dropped may not have arrived, so its tab stays open.
  function distrust() {
    cleared.clear()
    drafts.clear()
    resetVisit()
  }
  onLocalConnection(ctx, distrust)
  // Even a brief drop can lose a prompt.
  Server.Connected.Connect((connected) => {
    if (!connected && Servers.Current() === "local") distrust()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
  })
  schedule()
  return () => {
    const tabs = Tabs.List().filter((t) => t.server === "local" && t.sessionId)
    return {
      tabs: tabs.length,
      limit,
      drafts: tabs.filter((t) => drafts.has(t.id)).length,
      unknown: tabs.filter((t) => !drafts.has(t.id) && !cleared.has(t.id)).length,
    }
  }
}
module.exports = { tabRetention, disposable }
