/** @param {unknown} value @returns {Record<string,unknown>} */
function object(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid session response")
  return Object.fromEntries(Object.entries(value))
}

/** @param {unknown} raw @returns {SessionRecord | undefined} */
function decodeSession(raw) {
  const row = object(raw)
  const time = object(row.time)
  if (row.parentID || time.archived) return
  const { directory } = object(row.location)
  if (typeof row.id !== "string" || typeof directory !== "string" || typeof row.projectID !== "string")
    throw new Error("Missing session identity")
  const model = row.model && typeof row.model === "object" ? object(row.model) : {}
  const busy = typeof time.busy === "number" ? time.busy : undefined
  const idle = typeof time.idle === "number" ? time.idle : undefined
  return {
    id: row.id,
    title: typeof row.title === "string" ? row.title : "",
    directory,
    projectID: row.projectID,
    updated: Math.max(busy || 0, idle || 0) || (typeof time.created === "number" ? time.created : 0),
    empty: !row.title && !busy && !idle,
    ...(busy ? { busy } : {}),
    ...(idle ? { idle } : {}),
    ...(typeof time.viewed === "number" ? { viewed: time.viewed } : {}),
    ...(typeof model.id === "string" && typeof model.providerID === "string"
      ? { providerID: model.providerID, modelID: model.id }
      : {}),
  }
}

// The host knows the sessions it has visited. Page through the same root
// sessions as the old sidebar for the rest, retaining live status by ID.
/** @param {WindowContext} ctx @param {SessionRecord[]} saved @param {()=>void} invalidate */
function sessionIndex(ctx, saved, invalidate) {
  const { Server, Sessions } = ctx.services
  let rows = new Map(saved.map((row) => [row.id, row]))
  let ready = false
  let more = false
  let error = ""
  let revision = 0
  let disposed = false
  /** @type {TaskHandle | undefined} */
  let timer
  /** @type {Set<string>} */
  const dirty = new Set()
  let full = true
  let pending = false
  function list() {
    const known = Sessions.List({ server: "local" })
    const host = new Map(known.map((s) => [s.id, s]))
    /** @type {LocalSession[]} */
    const result = []
    for (const row of rows.values()) {
      const live = host.get(row.id)
      if (!ready && live) continue
      result.push({
        id: row.id,
        title: row.title,
        directory: row.directory,
        serverId: "local",
        projectId: row.projectID,
        status: live?.status,
        busy: live?.busy ?? (row.busy || 0) > (row.idle || 0),
        started: row.busy && row.busy > (row.idle || 0) ? row.busy : undefined,
        idle: row.idle,
        updated: row.updated,
      })
    }
    for (const s of known) if (!ready || s.parentId || (more && !rows.has(s.id))) result.push(s)
    return result
  }
  /** @param {string} path */
  async function request(path) {
    const reply = await Server.RequestAsync("GET", "/api/session" + path, undefined, { server: "local" })
    if (!reply.ok) throw new Error("Session lookup failed")
    return object(reply.json)
  }
  /** @param {number} token */
  async function pages(token) {
    /** @type {Map<string,SessionRecord>} */
    const next = new Map()
    let cursor = ""
    for (let page = 0; page < 4; page++) {
      const suffix = cursor ? "cursor=" + Server.EncodeUri(cursor) : "order=desc&parentID=null&archived=false"
      const response = await request("?limit=100&" + suffix)
      if (token !== revision) return
      if (!Array.isArray(response.data)) throw new Error("Missing sessions")
      for (const value of response.data) {
        const row = decodeSession(value)
        if (row) next.set(row.id, row)
      }
      const after = object(response.cursor).next
      cursor = typeof after === "string" ? after : ""
      if (!cursor) break
    }
    rows = next
    ready = true
    more = !!cursor
  }
  async function reload() {
    if (pending || disposed || !Server.IsLive()) return
    pending = true
    const token = revision
    const ids = Array.from(dirty).filter((id) => rows.has(id))
    dirty.clear()
    const all = full || !ready || ids.length > 8
    full = false
    try {
      if (all) await pages(token)
      else
        for (const id of ids) {
          const result = await request("/" + Server.EncodeUri(id))
          if (token !== revision) return
          const row = decodeSession(result.data)
          if (row && row.id === id) rows.set(id, row)
          else rows.delete(id)
        }
      error = ""
    } catch {
      error = "Could not refresh sessions"
    } finally {
      pending = false
      if (token !== revision || dirty.size) schedule()
      invalidate()
    }
  }
  function schedule() {
    if (timer || pending || disposed) return
    timer = task.delay(0.15, () => {
      timer = undefined
      void reload()
    })
  }
  function refresh() {
    full = true
    revision++
    schedule()
  }
  /** @param {string} id */
  function update(id) {
    // A page in flight may already contain an older copy of a new session.
    // Keep the ID until the page commits, then limit lookups to listed roots.
    if (!pending && !rows.has(id)) return
    dirty.add(id)
    schedule()
  }
  for (const event of ["created", "archived", "unarchived", "deleted", "moved", "forked"]) {
    Server.OnEvent("session." + event, { server: "local" }).Connect(refresh)
  }
  for (const event of ["renamed", "execution.started", "idle", "viewed", "execution.succeeded"]) {
    Server.OnEvent("session." + event, { server: "local" }).Connect((e) => {
      /** @type {unknown} */
      const payload = e.data
      if (payload && typeof payload === "object" && "sessionID" in payload && typeof payload.sessionID === "string")
        update(payload.sessionID)
      else refresh()
    })
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    revision++
    timer?.cancel()
  })
  Server.Connected.Connect(refresh)
  ctx.FocusChanged.Connect((focused) => {
    if (focused) refresh()
  })
  schedule()
  function unread() {
    const active = Sessions.Routed()
    return new Set(
      Array.from(rows.values())
        .filter((s) => s.idle && s.idle > (s.viewed || 0) && !(active?.serverId === "local" && active.id === s.id))
        .map((s) => s.id),
    )
  }
  return {
    list,
    refresh,
    unread,
    update,
    error: () => error,
    ready: () => ready,
    /** The session has finished work nobody has seen, even if it's open now. @param {string} id */
    unviewed: (id) => {
      const row = rows.get(id)
      return !!row?.idle && row.idle > (row.viewed || 0)
    },
    complete: () => ready && !more && !error && !full && !pending && !dirty.size,
    unused: (/** @type {string} */ directory) =>
      ready ? Array.from(rows.values()).find((s) => s.directory === directory && s.empty)?.id : undefined,
    snapshot: () => (ready ? Array.from(rows.values()).slice(0, 200) : undefined),
  }
}
module.exports = { sessionIndex, decodeSession }
