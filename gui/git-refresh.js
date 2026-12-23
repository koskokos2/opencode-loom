const { savedValue } = require("./stores")
const { folderBatches, priorities } = require("./git-model")
const { addSetting } = require("./settings-page")

/** @param {WindowContext} ctx @param {TreeData} data @param {()=>Promise<void>} health */
function installRefresh(ctx, data, health) {
  const { App, Server, Store, System, Sessions } = ctx.services
  const fetch = savedValue(Store, "fetch", { minutes: 3 })
  const choices = [0, 1, 3, 10]
  const interval = () => (choices.includes(fetch.Get().minutes) ? fetch.Get().minutes : 3)
  addSetting(ctx, {
    id: "background-fetch",
    title: "Fetch in the background",
    render: () =>
      require("@opencode/ui").select({
        label: "Fetch in the background",
        value: String(interval()),
        options: choices.map((value) => ({
          value: String(value),
          label: value === 0 ? "Off" : value === 1 ? "Every minute" : `Every ${value} minutes`,
        })),
        onChange: ({ value }) => {
          if (value && choices.includes(Number(value))) fetch.Set({ minutes: Number(value) })
        },
      }),
  })
  // Desktop reports focus transitions, not the initial state. Assume a new
  // window is focused, and keep the last reported state across plugin reloads.
  const focus = Store.Memory("windowFocused", { value: true })
  let focused = focus.Get().value
  let visible = true
  let asked = false
  let fetching = false
  let disposed = false
  /** @type {TaskHandle|undefined} */
  let timer
  /** @param {number} [atMost] Shortens the wait between fetches to this many minutes. */
  async function fetchDue(atMost = Infinity) {
    const minutes = interval()
    if (!focused || fetching || !minutes || !Server.IsLive() || disposed) return
    const hidden = data.prefs.options().hidden
    const directories = Array.from(data.git.keys()).filter((path) => !hidden.has(path))
    if (!directories.length) return
    fetching = true
    asked = true
    try {
      // The server deduplicates repositories across windows and publishes
      // each result as a fetched event. Never pull or prune on this timer.
      const periodMs = Math.min(minutes, atMost) * 60000
      for (const batch of folderBatches(directories)) await data.rpc("gitFetch", { directories: batch, periodMs })
    } catch {
      // Retry at the next focus or tick if the service is unavailable.
    } finally {
      fetching = false
    }
  }
  let tick = 0
  function schedule() {
    if (timer || !visible || disposed) return
    timer = task.delay(10, () => {
      // Cancelling the running task in Rune also cancels work it schedules.
      timer = undefined
      if (!visible || disposed) return
      tick = (tick + 1) % 6
      if (Server.IsLive()) {
        const routed = Sessions.Routed()
        const current = routed?.serverId === "local" ? routed.directory : ""
        if (!tick) data.pollGit()
        else if (tick % 2 === 0) data.pollGit(Array.from(priorities(data.index.list(), current, System.Now()).keys()))
        else if (current) data.pollGit([current])
        // The first fetch is due 10 seconds after startup, or as soon as folders are known.
        if (!asked || tick % 3 === 0) void fetchDue()
        if (focused && tick % 3 === 0) void health()
      }
      schedule()
    })
  }
  ctx.FocusChanged.Connect((value) => {
    focused = value
    focus.Set({ value })
    if (!focused) return
    visible = true
    void fetchDue(1)
    void health()
    schedule()
  })
  // Keep counting on a second screen; only a hidden or minimized window rests.
  App.VisibilityChanged.Connect((value) => {
    visible = value
    if (visible) return schedule()
    timer?.cancel()
    timer = undefined
  })
  schedule()
  fetch.Changed.Connect(() => void fetchDue())
  ctx.Disposing.Connect(() => {
    disposed = true
    timer?.cancel()
  })
}
module.exports = { installRefresh }
