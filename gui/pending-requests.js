const { eventDirectory, onLocalConnection, WITH_STATUS } = require("./server-events")

const waits = /** @type {const} */ ([
  ["/api/permission/request", "waiting-permission"],
  ["/api/form", "waiting-question"],
])
const ends = ["started", "succeeded", "failed", "interrupted"].map((event) => "session.execution." + event)

/** @param {unknown} value @returns {value is Record<string,unknown>} */
const record = (value) => !!value && typeof value === "object"

/** @param {unknown} value @param {string} key */
function text(value, key) {
  const field = record(value) ? value[key] : undefined
  return typeof field === "string" ? field : ""
}

/** Follows permission requests and questions in local sessions. Desktop reports a session as waiting only on the
 * window's own server, and there only the open session for a request made before the window connected.
 * @param {WindowContext} ctx @param {()=>void} invalidate */
function pendingRequests(ctx, invalidate) {
  const { Server, Sessions } = ctx.services
  /** @type {Map<string,{session:string,directory:string,status:"waiting-permission"|"waiting-question"}>} */
  const requests = new Map()
  /** The parents of subagents Desktop doesn't list. @type {Map<string,string>} */
  const parents = new Map()
  /** The latest read of each folder. A reply to any other one is out of date. @type {Map<string,number>} */
  const read = new Map()
  let reads = 0
  /** @type {Set<string>} */
  const unread = new Set()
  // Requests answered and sessions stopped during a read, whose reply may still list them.
  /** @type {Set<string>} */
  const settled = new Set()
  let reading = 0
  let revision = 0
  let failures = 0
  /** @type {TaskHandle | undefined} */
  let retry
  /** @param {string} path */
  const get = (path) => Server.RequestAsync("GET", path, undefined, WITH_STATUS).catch(() => undefined)
  function tryAgain() {
    retry ??= task.delay(Math.min(60, 2 ** ++failures), () => {
      retry = undefined
      for (const path of unread) read.delete(path)
      unread.clear()
      for (const { session } of requests.values()) void findParent(session)
      invalidate()
    })
  }
  /** @param {string} id */
  async function findParent(id) {
    const token = revision
    for (let depth = 0; depth < 32 && id && !Sessions.Get(id, "local"); depth++) {
      if (!parents.has(id)) {
        const reply = await get("/api/session/" + Server.EncodeUri(id))
        if (token !== revision || reply?.status === 404) return
        if (!reply?.ok) return tryAgain()
        /** @type {unknown} */
        const json = reply.json
        parents.set(id, json && typeof json === "object" && "data" in json ? text(json.data, "parentID") : "")
        if (!unread.size) failures = 0
        invalidate()
      }
      id = parents.get(id) || ""
    }
  }
  /** @param {unknown} item @param {"waiting-permission"|"waiting-question"} status @param {string} directory */
  function add(item, status, directory) {
    const id = text(item, "id")
    const session = text(item, "sessionID")
    if (!id || !session) return
    requests.set(id, { session, directory, status })
    void findParent(session)
  }
  /** @param {string} directory */
  async function load(directory) {
    const token = revision
    const latest = ++reads
    read.set(directory, latest)
    reading++
    const query = "?location%5Bdirectory%5D=" + Server.EncodeUri(directory)
    const replies = await Promise.all(waits.map(async ([path, status]) => ({ status, reply: await get(path + query) })))
    if (token !== revision) return
    if (read.get(directory) !== latest) {
      if (!--reading) settled.clear()
      return invalidate()
    }
    let failed = false
    for (const { status, reply } of replies) {
      /** @type {unknown} */
      const json = reply?.ok ? reply.json : undefined
      if (json && typeof json === "object" && "data" in json && Array.isArray(json.data)) {
        for (const item of json.data)
          if (!settled.has(text(item, "id")) && !settled.has(text(item, "sessionID"))) add(item, status, directory)
      } else if (reply?.status !== 404) failed = true
    }
    if (!--reading) settled.clear()
    if (failed) {
      unread.add(directory)
      tryAgain()
    } else if (!unread.size) failures = 0
    invalidate()
  }
  /** Marks each waiting session, or the closest one listed above it.
   * @param {LocalSession[]} rows */
  function apply(rows) {
    if (!Server.IsLive()) return rows
    /** @param {LocalSession} s */
    const running = (s) => !!s.busy || s.status === "busy"
    for (const s of rows) if (running(s) && s.directory && !read.has(s.directory)) void load(s.directory)
    if (!requests.size) return rows
    const listed = new Set(rows.map((s) => s.id))
    /** @type {Map<string,"waiting-permission"|"waiting-question">} */
    const waiting = new Map()
    for (const { session, status } of requests.values()) {
      let id = session
      for (let depth = 0; depth < 32 && id && !listed.has(id); depth++) id = parents.get(id) || ""
      if (waiting.get(id) !== "waiting-permission") waiting.set(id, status)
    }
    return rows.map((s) => {
      const status = waiting.get(s.id)
      if (!status || !running(s) || s.status === "waiting-permission" || s.status === "waiting-question") return s
      return { ...s, status }
    })
  }
  /** @param {(entry:[string,{session:string,directory:string}])=>boolean} gone */
  function drop(gone) {
    const size = requests.size
    for (const entry of requests) if (gone(entry)) requests.delete(entry[0])
    if (requests.size !== size) invalidate()
  }
  /** @param {string} prefix @param {(event:ServerEvent)=>void} receive */
  const on = (prefix, receive) => Server.OnEvent(prefix, { server: "local" }).Connect(receive)
  on("permission.asked", (event) => {
    add(event.data, "waiting-permission", eventDirectory(event))
    invalidate()
  })
  on("form.created", (event) => {
    /** @type {unknown} */
    const payload = event.data
    if (payload && typeof payload === "object" && "form" in payload)
      add(payload.form, "waiting-question", eventDirectory(event))
    invalidate()
  })
  for (const [type, key] of [
    ["permission.replied", "requestID"],
    ["form.replied", "id"],
    ["form.cancelled", "id"],
  ])
    on(type, (event) => {
      const id = text(event.data, key)
      if (reading) settled.add(id)
      drop(([request]) => request === id)
    })
  // Stopping a run withdraws its requests without an event of their own.
  for (const type of [...ends, "session.archived", "session.deleted"])
    on(type, (event) => {
      const id = text(event.data, "sessionID")
      if (reading) settled.add(id)
      drop(([, { session }]) => session === id)
    })
  // Reloading a folder's configuration does too.
  on("location.shutdown", (event) => {
    const directory = eventDirectory(event)
    if (directory) read.delete(directory)
    else read.clear()
    drop(([, request]) => !directory || request.directory === directory)
  })
  function reset() {
    revision++
    reading = 0
    failures = 0
    retry?.cancel()
    retry = undefined
    requests.clear()
    parents.clear()
    read.clear()
    unread.clear()
    settled.clear()
  }
  onLocalConnection(ctx, () => {
    reset()
    invalidate()
  })
  ctx.Disposing.Connect(reset)
  return { apply }
}
module.exports = { pendingRequests }
