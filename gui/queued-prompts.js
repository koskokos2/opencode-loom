const { WITH_STATUS } = require("./server-events")

// Desktop can drop the event that ends a queued prompt, and reverting a session removes its prompts without one.
const RECHECK_SECONDS = 30

/** Checks queued prompts against the server while there are any. Returns a function to call when one may have been added.
 * @param {WindowContext} ctx
 * @param {()=>ReturnType<typeof import("./generated/agent-activity").observeActivity>} observed
 * @param {()=>void} invalidate */
function recheckPrompts(ctx, observed, invalidate) {
  const { Server } = ctx.services
  /** @type {TaskHandle|undefined} */
  let timer
  let disposed = false
  async function check() {
    const log = observed()
    const prompts = log.prompts()
    const changes = await Promise.all(
      [...new Set(prompts.map(({ session }) => session))].map(async (session) => {
        const path = "/api/session/" + Server.EncodeUri(session) + "/inbox"
        const reply = await Server.RequestAsync("GET", path, undefined, WITH_STATUS).catch(() => undefined)
        /** @type {unknown} */
        const json = reply?.ok ? reply.json : undefined
        /** @type {unknown[]|undefined} */
        let items
        if (reply?.status === 404) items = []
        else if (json && typeof json === "object" && "data" in json && Array.isArray(json.data)) items = json.data
        if (!items) return false
        const waiting = new Set(items.map((item) => item && typeof item === "object" && "id" in item && item.id))
        // Only prompts queued before the read can be missing from it.
        const ended = prompts.filter((prompt) => prompt.session === session && !waiting.has(prompt.inboxID))
        for (const { root, inboxID } of ended)
          log.receive("session.inbox.cancelled", { sessionID: session, inboxID }, root, "", 0)
        return ended.length > 0
      }),
    )
    timer = undefined
    if (disposed) return
    if (changes.includes(true)) invalidate()
    schedule()
  }
  function schedule() {
    if (!timer && !disposed && observed().prompts().length) timer = task.delay(RECHECK_SECONDS, () => void check())
  }
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
  })
  return schedule
}
module.exports = { recheckPrompts }
