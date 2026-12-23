const { valid, instance } = require("./pr-dashboard-model")
const { savedValue } = require("./stores")
const { onLocalConnection } = require("./server-events")
const { addSetting } = require("./settings-page")

/** @typedef {import("../src/rpc/github-types").AgentPr} Offer */
/** @param {unknown} value @returns {value is Offer} */
function offer(value) {
  return (
    valid(value) &&
    "auto" in value &&
    typeof value.auto === "boolean" &&
    "at" in value &&
    Number.isSafeInteger(value.at)
  )
}
/** @param {WindowContext} ctx @param {Rpc} rpc */
function agentPrs(ctx, rpc) {
  const { Tabs, Server, Layout, Store, System } = ctx.services
  const mode = savedValue(Store, "agentPrs", { mode: "open" })
  const handled = savedValue(Store, "agentPrsHandled", { list: /** @type {{session:string,at:number}[]} */ ([]) })
  const changed = ctx.CreateSignal()
  /** @type {Map<string,Offer[]>} */
  const offers = new Map()
  /** @type {Set<string>} */
  const asked = new Set()
  let epoch = 0
  let disposed = false
  const cutoff = () => System.Now() - 7 * 86400000
  const sessions = () => new Set(Tabs.List().flatMap((t) => (t.server === "local" && t.sessionId ? [t.sessionId] : [])))
  /** @param {string} session */
  function pending(session) {
    const seen = new Set(
      handled
        .Get()
        .list.filter((row) => row.session === session)
        .map((row) => row.at),
    )
    return (offers.get(session) || []).filter((row) => row.at >= cutoff() && !seen.has(row.at))
  }
  /** @param {string} session @param {Offer[]} items */
  function dismiss(session, items) {
    const list = handled.Get().list.filter((row) => row.at >= cutoff())
    for (const { at } of items) list.push({ session, at })
    handled.Set({ list: list.slice(-2000) })
    changed.Fire()
  }
  /** @param {string} session @param {Offer} pr */
  function open(session, pr) {
    if (!sessions().has(session) || !pending(session).includes(pr)) return
    Layout.OpenPanel("pr", { instance: instance(pr), sessionId: session, mode: "select", background: true })
    dismiss(session, [pr])
  }
  /** @param {string} session @param {Offer[]} incoming */
  function receive(session, incoming) {
    if (disposed || !sessions().has(session)) return
    const list = new Map((offers.get(session) || []).map((pr) => [instance(pr), pr]))
    for (const pr of incoming) {
      if (!offer(pr) || pr.at < cutoff()) continue
      const old = list.get(instance(pr))
      if (!old || old.at < pr.at) list.set(instance(pr), pr)
    }
    offers.set(
      session,
      Array.from(list.values())
        .sort((a, b) => a.at - b.at)
        .slice(-50),
    )
    for (const pr of pending(session)) {
      if (!pr.auto || mode.Get().mode === "open") open(session, pr)
      else if (mode.Get().mode === "off") dismiss(session, [pr])
    }
    changed.Fire()
  }
  async function sync() {
    if (disposed || !Server.IsLive()) return
    const active = sessions()
    for (const id of asked)
      if (!active.has(id)) {
        asked.delete(id)
        offers.delete(id)
      }
    const ids = Array.from(active).filter((id) => !asked.has(id))
    if (!ids.length) return
    const token = epoch
    for (const id of ids) asked.add(id)
    try {
      const { prs } = await rpc("agentPrs", { sessionIDs: ids })
      if (token === epoch) for (const id of ids) if (prs[id]?.length) receive(id, prs[id])
    } catch {
      if (token === epoch) for (const id of ids) asked.delete(id)
    }
  }
  Server.OnEvent("rpc.opencode-worktree-sidebar.openPr", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const row = event.data
    if (offer(row) && "sessionID" in row && typeof row.sessionID === "string") receive(row.sessionID, [row])
  })
  onLocalConnection(ctx, (connected) => {
    epoch++
    offers.clear()
    asked.clear()
    changed.Fire()
    if (connected) void sync()
  })
  Tabs.Changed.Connect(() => void sync())
  mode.Changed.Connect(() => {
    for (const id of sessions()) receive(id, [])
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    epoch++
  })
  task.defer(() => void sync())
  addSetting(ctx, {
    id: "agent-prs",
    title: "When an agent creates a pull request",
    render: () =>
      require("@opencode/ui").select({
        label: "Agent pull requests",
        value: mode.Get().mode,
        options: [
          { value: "open", label: "Open in tab" },
          { value: "suggest", label: "Suggest above composer" },
          { value: "off", label: "Off" },
        ],
        onChange: ({ value }) => {
          if (value) mode.Set({ mode: value })
        },
      }),
  })
  ctx.AddComposerPill({
    id: "agent-pr",
    show: ({ sessionId }) => {
      changed.Version()
      if (mode.Get().mode !== "suggest") return
      const items = pending(sessionId).filter((row) => row.auto)
      if (!items.length) return
      return {
        label: items.length === 1 ? `PR #${items[0].number}` : `${items.length} PRs`,
        icon: "branch",
        rows: [
          ...items.map((pr) => ({
            id: instance(pr),
            label: `${pr.repo} #${pr.number}`,
            run: () => open(sessionId, pr),
          })),
          { id: "dismiss", label: "Dismiss", run: () => dismiss(sessionId, items) },
        ],
      }
    },
  })
}
module.exports = { agentPrs, offer }
