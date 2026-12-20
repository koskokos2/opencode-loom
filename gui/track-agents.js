const { observeActivity, formatElapsed } = require("./generated/agent-activity")

/** @param {WindowContext} ctx @param {()=>void} invalidate */
function trackAgents(ctx, invalidate) {
  const { Sessions, Server, System, Toast } = ctx.services
  const clock = ctx.CreateSignal()
  const detail = ctx.CreateSignal()
  /** @type {Map<string,{start:number,quiet?:number}>} */
  const running = new Map()
  /** @type {Map<string,LocalSession[]>} */
  const children = new Map()
  /** @type {Map<string,string>} */
  const parents = new Map()
  let observed = observeActivity()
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
  /** @type {TaskHandle|undefined} */
  let redraw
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
  // grace period independently, even when all preview surfaces are hidden.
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
        deadline = 0
        invalidate()
      })
  }
  // Keep the model stable on clock ticks. Only a change to a family’s
  // activity (including the end of a quiet interval) needs a new grouping.
  /** @param {LocalSession[]} rows */
  function aggregate(rows) {
    const now = System.Now()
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
      roots.push(run || waiting ? { ...s, busy: !!run, status: waiting?.status || s.status } : s)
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
    if (observed.receive(event.type, payload, family, event.directory || s?.directory || "", System.Now())) invalidate()
    if (!redraw)
      redraw = task.delay(0.15, () => {
        redraw = undefined
        detail.Fire()
      })
  }
  for (const event of [
    "execution.started",
    "inbox.",
    "step.started",
    "step.ended",
    "tool.input.started",
    "tool.called",
    "tool.success",
    "tool.failed",
    "tool.progress",
  ])
    Server.OnEvent("session." + event, { server: "local" }).Connect(receive)
  Server.Connected.Connect((connected) => {
    if (connected) return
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
    detail.Fire()
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
    handoff?.cancel()
    expiry?.cancel()
    redraw?.cancel()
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
    detail,
    children,
    running,
    observed: () => observed,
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
