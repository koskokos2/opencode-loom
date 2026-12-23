const { onLocalConnection, WITH_STATUS } = require("./server-events")

// Desktop drops the events it had waiting when the computer wakes or the window is uncovered, without a disconnect. A job
// that ended then would show as running for good.
const RECHECK_SECONDS = 30

/** @param {unknown} value */
function decodeJob(value) {
  if (!value || typeof value !== "object") return
  if (!("id" in value) || typeof value.id !== "string") return
  if (!("sessionID" in value) || typeof value.sessionID !== "string") return
  return { id: value.id, session: value.sessionID, running: "status" in value && value.status === "running" }
}

/** Follows the commands, scripts and subagents that keep running in the background after an agent's turn ends.
 * @param {WindowContext} ctx @param {()=>void} invalidate */
function backgroundJobs(ctx, invalidate) {
  const { Server } = ctx.services
  /** The session each running job belongs to. @type {Map<string,string>} */
  let jobs = new Map()
  // Jobs that changed while the list was loading, which may still show how they were before.
  /** @type {Set<string>} */
  const touched = new Set()
  let revision = 0
  let failures = 0
  /** @type {TaskHandle | undefined} */
  let retry
  function stop() {
    revision++
    failures = 0
    retry?.cancel()
    retry = undefined
  }
  /** @param {number} seconds */
  function loadAfter(seconds) {
    retry?.cancel()
    retry = task.delay(seconds, () => {
      retry = undefined
      void load()
    })
  }
  async function load() {
    const token = ++revision
    touched.clear()
    const path = "/api/experimental/job?status=running"
    const reply = await Server.RequestAsync("GET", path, undefined, WITH_STATUS).catch(() => undefined)
    if (token !== revision) return
    // An older server doesn't list background jobs.
    if (reply?.status === 404) return
    if (!reply?.ok) {
      return loadAfter(Math.min(60, 2 ** ++failures))
    }
    failures = 0
    /** @type {unknown} */
    const json = reply.json
    if (!json || typeof json !== "object" || !("data" in json) || !Array.isArray(json.data)) return
    const next = new Map([...jobs].filter(([id]) => touched.has(id)))
    for (const value of json.data) {
      const job = decodeJob(value)
      if (job?.running && !touched.has(job.id)) next.set(job.id, job.session)
    }
    const changed = next.size !== jobs.size || [...next.keys()].some((id) => !jobs.has(id))
    jobs = next
    if (jobs.size) loadAfter(RECHECK_SECONDS)
    if (changed) invalidate()
  }
  Server.OnEvent("experimental.job.updated", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    const job = payload && typeof payload === "object" && "info" in payload ? decodeJob(payload.info) : undefined
    if (!job) return
    touched.add(job.id)
    // Progress updates repeat the state a job is already in.
    if (jobs.has(job.id) === job.running) return
    if (job.running) {
      jobs.set(job.id, job.session)
      if (!retry) loadAfter(RECHECK_SECONDS)
    } else jobs.delete(job.id)
    invalidate()
  })
  onLocalConnection(ctx, (connected) => {
    stop()
    if (connected) return void load()
    if (!jobs.size) return
    jobs = new Map()
    invalidate()
  })
  ctx.Disposing.Connect(stop)
  if (Server.IsLive()) void load()
  return { sessions: () => new Set(jobs.values()) }
}
module.exports = { backgroundJobs }
