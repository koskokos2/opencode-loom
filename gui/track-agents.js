const { observeActivity, formatElapsed } = require("./generated/agent-activity")
const { backgroundJobs } = require("./background-jobs")
const { pendingRequests } = require("./pending-requests")
const { recheckPrompts } = require("./queued-prompts")
const { onLocalConnection } = require("./server-events")

// Desktop can approve a permission request on its own. Only show one that has
// stayed pending this long, so approved requests don't flash as waiting.
const ATTENTION_MS = 1200

/** @param {WindowContext} ctx @param {()=>void} invalidate */
function trackAgents(ctx, invalidate) {
  const { Sessions, Server, System, Toast } = ctx.services
  const clock = ctx.CreateSignal()
  const jobs = backgroundJobs(ctx, invalidate)
  const requests = pendingRequests(ctx, invalidate)
  /** @type {Map<string,{start:number,quiet?:number}>} */
  const running = new Map()
  /** @type {Map<string,LocalSession[]>} */
  const children = new Map()
  /** @type {Map<string,string>} */
  const parents = new Map()
  let observed = observeActivity()
  const recheck = recheckPrompts(ctx, () => observed, invalidate)
  /** @type {Collision[]} */
  let conflicts = []
  /** @type {((item:Collision)=>void)|undefined} */
  let compare
  /** @type {{directory:string,file:string,handle:ReturnType<typeof Toast.Show>}|undefined} */
  let notice
  /** @type {TaskHandle|undefined} */
  let timer
  /** @type {TaskHandle|undefined} */
  let handoff
  /** @type {TaskHandle|undefined} */
  let expiry
  /** @type {Map<string,number>} */
  const asked = new Map()
  /** @type {TaskHandle|undefined} */
  let attention
  let disposed = false
  let deadline = 0
  // Let each visible render request the next tick. Closing the last surface
  // then leaves at most one outstanding callback, even if the model is stale.
  function clockVersion() {
    const version = clock.Version()
    if (timer || disposed || !running.size) return version
    timer = task.delay(1, () => {
      timer = undefined
      clock.Fire()
    })
    return version
  }
  // Inbox can show a running session without rendering any clocks. End the
  // grace period independently, even when no clock is rendered.
  function scheduleHandoff() {
    if (handoff || disposed) return
    let next = Infinity
    for (const run of running.values()) if (run.quiet !== undefined) next = Math.min(next, run.quiet + 2000)
    if (!Number.isFinite(next)) return
    handoff = task.delay(Math.max(0.01, (next - System.Now()) / 1000), () => {
      handoff = undefined
      const now = System.Now()
      let changed = false
      for (const [id, run] of running)
        if (run.quiet !== undefined && now - run.quiet >= 2000) {
          running.delete(id)
          changed = true
        }
      if (changed) invalidate()
      scheduleHandoff()
    })
  }
  /** @param {string} id */
  function root(id) {
    for (let depth = 0; depth < 32; depth++) {
      const parent = parents.get(id)
      if (!parent) break
      id = parent
    }
    return id
  }
  /** @param {Collision} c */
  function title(c) {
    return (c.shared.length ? "Agents edited the same lines in " : "Agents edited ") + c.file
  }
  /** @param {LocalSession[]} rows @param {number} now */
  function reconcile(rows, now) {
    if (!observed.expires() && !conflicts.length) return
    const locations = new Map(rows.map((s) => [s.id, s.directory]))
    const previous = conflicts
    conflicts = observed.conflicts(now, locations)
    const first = conflicts.find((c) => !previous.some((p) => p.file === c.file && p.directory === c.directory))
    if (first) {
      const names = first.rows.map((edit) => rows.find((s) => s.id === edit.id)?.title).join(" · ")
      task.defer(() => {
        if (!disposed) {
          const handle = Toast.Show({
            title: title(first),
            description: names,
            actions: [
              {
                label: "Compare edits",
                run: () => compare?.(first),
              },
            ],
          })
          notice = { directory: first.directory, file: first.file, handle }
        }
      })
    }
    const next = observed.expires() || 0
    if (next === deadline) return
    deadline = next
    expiry?.cancel()
    if (next)
      expiry = task.delay(Math.max(0.01, (next - now) / 1000), () => {
        expiry = undefined
        deadline = 0
        invalidate()
      })
  }
  /** @param {LocalSession[]} rows @param {number} now */
  function settle(rows, now) {
    let next = Infinity
    const pending = new Set()
    const settled = rows.map((s) => {
      if (s.status !== "waiting-permission") return s
      pending.add(s.id)
      const since = asked.get(s.id) ?? now
      asked.set(s.id, since)
      if (now - since >= ATTENTION_MS) return s
      next = Math.min(next, since + ATTENTION_MS)
      return { ...s, status: /** @type {const} */ ("busy") }
    })
    for (const id of asked.keys()) if (!pending.has(id)) asked.delete(id)
    attention?.cancel()
    attention = undefined
    if (Number.isFinite(next) && !disposed)
      attention = task.delay(Math.max(0.01, (next - now) / 1000), () => {
        attention = undefined
        invalidate()
      })
    return settled
  }
  // Keep the model stable on clock ticks. Only a change to a family’s
  // activity (including the end of a quiet interval) needs a new grouping.
  /** @param {LocalSession[]} listed */
  function aggregate(listed) {
    const now = System.Now()
    const rows = settle(requests.apply(listed), now)
    children.clear()
    parents.clear()
    for (const s of rows) if (s.parentId) parents.set(s.id, s.parentId)
    for (const s of rows)
      if (s.parentId) {
        const id = root(s.id)
        const list = children.get(id) || []
        list.push(s)
        children.set(id, list)
      }
    const queued = observed.queued()
    const background = new Set([...jobs.sessions()].map((id) => root(id)))
    const active = new Set()
    const roots = []
    for (const s of rows) {
      if (s.parentId) continue
      const child = children.get(s.id) || []
      const waiting = child.find((c) => c.status === "waiting-permission" || c.status === "waiting-question")
      const busy = s.busy || s.status === "busy" || queued.has(s.id) || child.some((c) => c.busy || c.status === "busy")
      let run = running.get(s.id)
      if (busy) {
        if (!run) running.set(s.id, (run = { start: now }))
        run.start = Math.min(run.start, s.started || now)
        run.quiet = undefined
      } else if (run) {
        run.quiet ??= now
        if (now - run.quiet >= 2000) run = undefined
      }
      if (run) active.add(s.id)
      const row = background.has(s.id) ? { ...s, background: true } : s
      roots.push(run || waiting ? { ...row, busy: !!run, status: waiting?.status || s.status } : row)
    }
    for (const id of running.keys()) if (!active.has(id)) running.delete(id)
    scheduleHandoff()
    reconcile(roots, now)
    return roots
  }
  /** @param {ServerEvent} event */
  function receive(event) {
    /** @type {unknown} */
    const payload = event.data
    if (
      disposed ||
      !payload ||
      typeof payload !== "object" ||
      !("sessionID" in payload) ||
      typeof payload.sessionID !== "string"
    )
      return
    const id = payload.sessionID
    const s = Sessions.Get(id, "local")
    if (s?.parentId) parents.set(id, s.parentId)
    const family = root(id)
    if (event.type === "session.execution.started" && family === id && !running.has(id)) observed.reset(id)
    if (observed.receive(event.type, payload, family, s?.directory || "", System.Now())) invalidate()
    recheck()
  }
  for (const event of [
    "execution.started",
    "inbox.",
    "tool.input.started",
    "tool.called",
    "tool.success",
    "tool.failed",
  ])
    Server.OnEvent("session." + event, { server: "local" }).Connect(receive)
  // Each request gets its own delay, unless the session already shows as waiting.
  Server.OnEvent("permission.replied", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (!payload || typeof payload !== "object" || !("sessionID" in payload)) return
    if (typeof payload.sessionID !== "string") return
    const since = asked.get(payload.sessionID)
    if (since !== undefined && System.Now() - since < ATTENTION_MS) asked.delete(payload.sessionID)
  })
  onLocalConnection(ctx, (connected) => {
    if (connected) return
    asked.clear()
    attention?.cancel()
    attention = undefined
    observed = observeActivity()
    running.clear()
    conflicts = []
    deadline = 0
    expiry?.cancel()
    timer?.cancel()
    timer = undefined
    handoff?.cancel()
    handoff = undefined
    invalidate()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
    handoff?.cancel()
    expiry?.cancel()
    attention?.cancel()
  })
  /** @param {string} id */
  function elapsed(id) {
    const run = running.get(id)
    return run ? formatElapsed(System.Now() - run.start) : ""
  }
  return {
    aggregate,
    elapsed,
    title,
    clockVersion,
    children,
    running,
    conflicts: () => conflicts,
    dismissNotice: (/** @type {Collision} */ item) => {
      if (notice && notice.directory === item.directory && notice.file === item.file) {
        notice.handle.Dismiss()
        notice = undefined
      }
    },
    onCompare: (/** @type {(item:Collision)=>void} */ fn) => {
      compare = fn
    },
  }
}
module.exports = { trackAgents }
