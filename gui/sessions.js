const { onLocalConnection, WITH_STATUS } = require("./server-events")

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
    ...(row.outcome === "failed" ? { failed: true } : {}),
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
  let failures = 0
  // The host also lists sessions past the last page, but doesn't say which are
  // archived. Each is looked up once; events keep the answer current after that.
  /** @type {Set<string>} */
  const unchecked = new Set()
  /** @type {Set<string>} */
  const older = new Set()
  /** @type {Set<string>} */
  const absent = new Set()
  function list() {
    const known = Sessions.List({ server: "local" })
    const host = new Map(known.map((s) => [s.id, s]))
    /** @type {LocalSession[]} */
    const result = []
    for (const row of rows.values()) {
      const live = host.get(row.id)
      if (!ready && live) {
        result.push(live)
        continue
      }
      result.push({
        id: row.id,
        title: row.title,
        directory: row.directory,
        serverId: "local",
        projectId: row.projectID,
        status: live?.status ?? (row.failed ? "error" : undefined),
        busy: live?.busy ?? (row.busy || 0) > (row.idle || 0),
        started: row.busy && row.busy > (row.idle || 0) ? row.busy : undefined,
        idle: row.idle,
        updated: row.updated,
      })
    }
    const fixture = !Server.IsLive()
    for (const s of known) {
      if (s.parentId) result.push(s)
      else if (rows.has(s.id)) continue
      else if (fixture) result.push(s)
      else if (more && !absent.has(s.id)) unchecked.add(s.id)
    }
    if (unchecked.size) schedule()
    return result
  }
  /** @param {string} path */
  async function request(path) {
    const reply = await Server.RequestAsync("GET", "/api/session" + path, undefined, { server: "local" })
    if (!reply.ok) throw new Error("Session lookup failed")
    return object(reply.json)
  }
  /** The session as it is now, or nothing once it's archived or deleted. @param {string} id */
  async function lookup(id) {
    const reply = await Server.RequestAsync("GET", "/api/session/" + Server.EncodeUri(id), undefined, WITH_STATUS)
    if (reply.status === 404) return
    if (!reply.ok) throw new Error("Session lookup failed")
    const row = decodeSession(object(reply.json).data)
    return row?.id === id ? row : undefined
  }
  /** @param {number} token */
  async function checkOlder(token) {
    for (const id of unchecked) if (rows.has(id) && !older.has(id)) unchecked.delete(id)
    await Promise.all(
      Array.from(unchecked)
        .slice(0, 20)
        .map(async (id) => {
          const row = await lookup(id)
          if (token !== revision) return
          unchecked.delete(id)
          if (row) {
            rows.set(id, row)
            older.add(id)
          } else forget(id)
        }),
    )
  }
  /** @param {string} id */
  function forget(id) {
    rows.delete(id)
    older.delete(id)
    unchecked.delete(id)
    absent.add(id)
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
    for (const id of older) {
      const row = rows.get(id)
      if (cursor && row && !next.has(id)) next.set(id, row)
      else older.delete(id)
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
    let all = full || !ready || ids.length > 8
    full = false
    if (all) for (const id of ids) if (older.has(id)) unchecked.add(id)
    try {
      if (all) await pages(token)
      else
        while (ids.length) {
          const row = await lookup(ids[0])
          if (token !== revision) return
          if (row) rows.set(ids[0], row)
          else rows.delete(ids[0])
          ids.shift()
        }
      all = false
      if (token !== revision) return
      await checkOlder(token)
      if (token !== revision) return
      error = ""
      failures = 0
    } catch {
      if (token !== revision) return
      error = "Could not refresh sessions"
      failures++
      if (all) full = true
      else for (const id of ids) dirty.add(id)
    } finally {
      pending = false
      if (full || dirty.size || unchecked.size) schedule()
      invalidate()
    }
  }
  function schedule() {
    if (timer || pending || disposed) return
    timer = task.delay(failures ? Math.min(60, 2 ** failures) : 0.15, () => {
      timer = undefined
      void reload()
    })
  }
  function refresh() {
    full = true
    revision++
    if (failures) {
      failures = 0
      timer?.cancel()
      timer = undefined
    }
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
    Server.OnEvent("session." + event, { server: "local" }).Connect((e) => {
      /** @type {unknown} */
      const payload = e.data
      if (payload && typeof payload === "object") {
        if (event === "created" && "parentID" in payload && payload.parentID) return
        if ("sessionID" in payload && typeof payload.sessionID === "string") {
          if (event === "archived" || event === "deleted") forget(payload.sessionID)
          else absent.delete(payload.sessionID)
        }
      }
      refresh()
    })
  }
  for (const event of [
    "renamed",
    "idle",
    "viewed",
    "execution.started",
    "execution.succeeded",
    "execution.failed",
    "execution.interrupted",
  ]) {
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
  onLocalConnection(ctx, (connected) => {
    if (!connected) return
    // Sessions may have been archived or restored while events couldn't arrive.
    for (const id of older) unchecked.add(id)
    absent.clear()
    refresh()
  })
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
