const { savedValue } = require("./stores")
const { priorities } = require("./git-model")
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
  // Desktop reports focus transitions, not the initial state. Start local
  // checks immediately, but wait for confirmed focus before fetching.
  /** @type {boolean | undefined} */
  let focused
  let visible = true
  let fetching = false
  let disposed = false
  /** @type {TaskHandle|undefined} */
  let timer
  async function fetchDue() {
    const minutes = interval()
    if (!focused || fetching || !minutes || !Server.IsLive() || disposed) return
    const hidden = data.prefs.options().hidden
    const directories = Array.from(data.git.keys()).filter((path) => !hidden.has(path))
    if (!directories.length) return
    fetching = true
    try {
      // The server deduplicates repositories across windows and publishes
      // each result as a fetched event. Never pull or prune on this timer.
      await data.rpc("gitFetch", { directories, periodMs: minutes * 60000 })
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
        if (focused && tick % 3 === 0) {
          void fetchDue()
          void health()
        }
      }
      schedule()
    })
  }
  ctx.FocusChanged.Connect((value) => {
    focused = value
    if (!focused) return
    visible = true
    void fetchDue()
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
