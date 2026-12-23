/** The folder an event is about. Desktop passes it inside the payload and leaves `event.directory` unset.
 * @param {ServerEvent} event */
function eventDirectory(event) {
  /** @type {unknown} */
  const payload = event.data
  if (!payload || typeof payload !== "object" || !("eventLocation" in payload)) return ""
  const location = payload.eventLocation
  if (!location || typeof location !== "object" || !("directory" in location)) return ""
  return typeof location.directory === "string" ? location.directory : ""
}

/** For a GET whose status matters: Desktop reports every failed one as status 0 unless it's given a timeout. */
const WITH_STATUS = { server: "local", timeout: 15 }

// Desktop reports a server as disconnected as soon as one request fails, and as connected again at its next answer.
const DROP_SECONDS = 10
// A server that is back is reported by both signals, in either order.
const RETURN_SECONDS = 1
// Sent by the local server while it works, even with every agent idle. Listening to every type would bring each
// streamed word here.
const SIGNS_OF_LIFE = ["session.execution.", "session.tool.called", "rpc.opencode-worktree-sidebar."]

/** Follows the connection to the local server, which stays open while the window works with another one. Each
 * `changed(false)` is followed by one `changed(true)`. A drop that ends on its own goes unreported, since no event was
 * missed. A new event stream always reports both, because the server may have restarted without this window noticing.
 *
 * `Server.Connected` speaks only for the server the window works with, and also fires when that changes. From another
 * server, a return without a new stream shows only in the local server's next event.
 * @param {WindowContext} ctx @param {(connected:boolean)=>void} changed */
function onLocalConnection(ctx, changed) {
  const { Server, Servers } = ctx.services
  let up = true
  /** Reports the opposite of `up` when it runs. @type {TaskHandle|undefined} */
  let timer
  function stop() {
    timer?.cancel()
    timer = undefined
  }
  /** @param {boolean} connected */
  function report(connected) {
    up = connected
    changed(connected)
  }
  Server.OnEvent("server.connected", { server: "local" }).Connect(() => {
    stop()
    if (up) report(false)
    report(true)
  })
  /** One failed request of Desktop's own can look like a drop for most of a minute while nothing else happens. */
  async function answers() {
    const options = { server: "local", timeout: 5 }
    const reply = await Server.RequestAsync("GET", "/api/info", undefined, options).catch(() => undefined)
    return !!reply?.ok
  }
  /** Reports the opposite of `up` unless that changes back first. @param {number} seconds */
  function expect(seconds) {
    timer ??= task.delay(seconds, async () => {
      const alive = up && (await answers())
      timer = undefined
      if (alive) expect(DROP_SECONDS)
      else report(!up)
    })
  }
  for (const prefix of SIGNS_OF_LIFE)
    Server.OnEvent(prefix, { server: "local" }).Connect(() => {
      if (!up) expect(RETURN_SECONDS)
    })
  Server.Connected.Connect((connected) => {
    if (Servers.Current() !== "local") {
      // Nothing says from here whether the drop lasted. If it did, a new stream will tell.
      if (up) stop()
      return
    }
    if (connected === up) return stop()
    expect(connected ? RETURN_SECONDS : DROP_SECONDS)
  })
  ctx.Disposing.Connect(stop)
}
module.exports = { eventDirectory, onLocalConnection, WITH_STATUS }
