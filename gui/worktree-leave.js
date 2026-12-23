const { family } = require("./session-family")

/** Follows whether this window still shows a session at the moment that session is archived with its worktree. Desktop
 * then closes the tab and shows another, but reports the new route only after the archive's event. So a route reported
 * before the event or the reply is the person's own choice, which stays.
 * @param {WindowContext} ctx */
function departures(ctx) {
  const { Server, Sessions } = ctx.services
  function current() {
    const session = Sessions.Routed()
    return session?.serverId === "local" ? session.id : undefined
  }
  let line = family(Sessions, current())
  Sessions.RoutedChanged.Connect(() => {
    line = family(Sessions, current())
  })
  /** @type {Map<string,()=>void>} */
  const waiting = new Map()
  /** Whether that session or one of its subagents is on screen. @param {string} id */
  function shows(id) {
    line = family(Sessions, line[0], line)
    return line.includes(id)
  }
  /** @param {string} id */
  function archived(id) {
    const leave = waiting.get(id)
    waiting.delete(id)
    if (leave && shows(id)) leave()
  }
  Server.OnEvent("session.archived", { server: "local" }).Connect((event) => {
    /** @type {unknown} */
    const payload = event.data
    if (payload && typeof payload === "object" && "sessionID" in payload && typeof payload.sessionID === "string")
      archived(payload.sessionID)
  })
  return {
    shows,
    /** Calls `leave` once the session is archived, if it's on screen now and still is then.
     * @param {string} id @param {()=>void} leave */
    expect(id, leave) {
      if (shows(id)) waiting.set(id, leave)
    },
    archived,
    /** @param {string} id */
    cancel: (id) => void waiting.delete(id),
  }
}
module.exports = { departures }
