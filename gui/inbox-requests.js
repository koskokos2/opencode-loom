const { requestVersion, requestsIn, waitingRequests } = require("./inbox-model")
const { onLocalConnection } = require("./server-events")

// Desktop can approve a request on its own. Matches how long one stays pending before the sidebar shows it.
const ATTENTION_SECONDS = 1.2
// Statuses come and go while they load.
const LOADING_MS = 3000

/** @param {unknown} value @returns {value is Record<string,unknown>} */
const record = (value) => !!value && typeof value === "object"

/** @param {unknown} value @param {string} key */
function text(value, key) {
  const field = record(value) ? value[key] : undefined
  return typeof field === "string" ? field : ""
}

/** Ends "Until the next update" on a waiting session once its request is answered or another one stays pending.
 * Sessions say that they are waiting, not on which request, so an unchanged status can't show either.
 * @param {WindowContext} ctx @param {TreeData} data @param {StoreValue<{list:import("./inbox-model").Rule[]}>} rules */
function snoozedRequests(ctx, data, rules) {
  const { Server, Servers, System } = ctx.services
  /** Requests asked after the snooze, by ID. @type {Map<string,TaskHandle>} */
  const later = new Map()
  /** Snoozed requests this window has shown as pending. @type {Set<string>} */
  const seen = new Set()
  /** @type {TaskHandle|undefined} */
  let timer
  let shown = "local"
  let settled = 0
  function restart() {
    timer?.cancel()
    timer = undefined
    seen.clear()
    settled = System.Now() + LOADING_MS
  }
  /** @param {import("./inbox-model").Rule} rule */
  const requestsOf = (rule) => (rule.until === 0 ? requestsIn(rule.version) : undefined)
  const snoozed = () => rules.Get().list.flatMap((rule) => requestsOf(rule) ?? [])
  /** @param {(request:string)=>boolean} over */
  function wake(over) {
    const { list } = rules.Get()
    const next = list.flatMap((rule) => {
      const requests = requestsOf(rule)
      const left = requests?.filter((request) => !over(request))
      if (!left || left.length === requests?.length) return [rule]
      return left.length ? [{ ...rule, version: requestVersion(left) }] : []
    })
    if (next.length !== list.length || next.some((rule, i) => rule !== list[i])) rules.Set({ list: next })
  }
  /** @param {string} id */
  const wakeSession = (id) => wake((request) => request.startsWith(id + " "))
  /** @param {string} id */
  const isListed = (id) => data.index.list().some((s) => s.id === id)
  /** Desktop doesn't list every subagent. Its request shows on the closest session above that it does.
   * @param {string} id */
  async function wakeAbove(id) {
    for (let depth = 0; depth < 32 && id && !isListed(id); depth++) {
      const reply = await Server.RequestAsync("GET", "/api/session/" + Server.EncodeUri(id), undefined, {
        server: "local",
      }).catch(() => undefined)
      /** @type {unknown} */
      const json = reply?.ok ? reply.json : undefined
      id = record(json) ? text(json.data, "parentID") : ""
    }
    if (id) wakeSession(id)
  }
  /** @param {string} id */
  function wakeShown(id) {
    if (isListed(id)) wakeSession(id)
    else if (snoozed().length) void wakeAbove(id)
  }
  /** @param {string} session @param {string} id */
  function asked(session, id) {
    if (!session || !id || later.has(id) || !snoozed().length) return
    later.set(
      id,
      task.delay(ATTENTION_SECONDS, () => {
        later.delete(id)
        wakeShown(session)
      }),
    )
  }
  /** @param {string} session @param {string} id */
  function answered(session, id) {
    const pending = later.get(id)
    pending?.cancel()
    later.delete(id)
    if (!pending && session) wakeShown(session)
  }
  /** @param {string} name @param {(payload:unknown)=>void} run */
  const on = (name, run) => Server.OnEvent(name, { server: "local" }).Connect((event) => run(event.data))
  on("permission.asked", (payload) => asked(text(payload, "sessionID"), text(payload, "id")))
  on("permission.replied", (payload) => answered(text(payload, "sessionID"), text(payload, "requestID")))
  on("form.created", (payload) => {
    const form = record(payload) ? payload.form : undefined
    asked(text(form, "sessionID"), text(form, "id"))
  })
  for (const name of ["form.replied", "form.cancelled"])
    on(name, (payload) => answered(text(payload, "sessionID"), text(payload, "id")))
  // Each run asks afresh, and nothing stays pending once one ends.
  on("session.execution.", (payload) => {
    const id = text(payload, "sessionID")
    if (id) wakeSession(id)
  })
  // Statuses come from the window's server, and from the local one's rows while the window is on another.
  Server.Connected.Connect(restart)
  onLocalConnection(ctx, restart)
  ctx.Disposing.Connect(() => {
    restart()
    for (const task of later.values()) task.cancel()
  })

  /** Notices a request that ended without an event, by its session no longer waiting. */
  function watch() {
    rules.Version()
    const server = Servers.Current() || "local"
    if (server !== shown) restart()
    shown = server
    if (!snoozed().length) return
    // Desktop reports waiting only on the window's own server. On another one, the sidebar's rows know instead. They
    // hold back a request they have only just seen, so here Desktop's are better.
    const away = server !== "local"
    const listed = new Set(data.index.list().map((s) => `${s.id} ${s.status}`))
    if (away) data.groups()
    if (System.Now() < settled) return
    /** @type {Set<string>} */
    const over = new Set()
    for (const rule of rules.Get().list) {
      const root = rule.key.slice("session:".length)
      const item = away ? data.find(root)?.item : undefined
      if (away && !item) continue
      const now = item ? new Set(waitingRequests(data, item)) : listed
      for (const request of requestsOf(rule) ?? []) {
        // In a row, a subagent's request hides whether its parent has one too.
        const hidden = away && now.size && request.startsWith(root + " ")
        if (now.has(request)) seen.add(request)
        else if (seen.has(request) && !hidden) over.add(request)
      }
    }
    if (!over.size || timer) return
    // Never write to a store while rendering.
    timer = task.defer(() => {
      timer = undefined
      for (const request of over) seen.delete(request)
      wake((request) => over.has(request))
    })
  }
  return { watch }
}
module.exports = { snoozedRequests }
