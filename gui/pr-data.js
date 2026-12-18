const { savedValue } = require("./stores")
// Both PR surfaces subscribe to the same load. A view can close while Linear
// registers its tools; only a visible Sprint view should ask for another page.
/** @param {WindowContext} ctx @param {TreeData} data @param {()=>boolean} watching */
function createPrData(ctx, data, watching) {
  const { Store, System, Server } = ctx.services
  const changed = ctx.CreateSignal()
  /** @type {StoreValue<{hidden:string[]}>} */
  const teams = savedValue(Store, "sprintTeams", { hidden: [] })
  const enabled = savedValue(Store, "sprintPrs", { shown: true })
  const directories = () =>
    data
      .groups()
      .groups.map((group) => group.path)
      .filter(Boolean)
  /** @type {Sprint | undefined} */
  let sprint
  /** @type {PullRequests | undefined} */
  let lists
  /** @type {TaskHandle | undefined} */
  let timer
  let version = 0
  let loading = false
  let listing = false
  let sprintAt = 0
  let loadedAt = 0
  let sprintError = ""
  let listError = ""
  let epoch = 0
  let listEpoch = 0
  /** @type {((rows:PullRequests["prs"])=>void)|undefined} */
  let onResult
  let disposed = false
  const stale = (/** @type {number} */ token) => disposed || token !== epoch
  function notify() {
    if (disposed) return
    version++
    changed.Fire()
  }
  function stop() {
    timer?.cancel()
    timer = undefined
  }
  function schedule() {
    if (!timer && watching() && enabled.Get().shown && !disposed)
      timer = task.delay(1, () => {
        timer = undefined
        if (watching()) void readSprint(false, true)
      })
  }
  async function readSprint(force = false, poll = false, recheck = false) {
    if (loading || disposed || !enabled.Get().shown) return
    if (!force && !poll && sprint?.refreshing) return schedule()
    if (!force && !poll && sprintAt && System.Now() - sprintAt < 60000) {
      if (!recheck) return
      // A different window may have signed out. Recheck the account while
      // allowing both the server and gh to reuse the warm result.
      poll = true
    }
    stop()
    const token = epoch
    loading = true
    sprintError = ""
    notify()
    try {
      const response = await data.rpc("linearSprintPrs", {
        directories: directories(),
        hiddenTeams: teams.Get().hidden,
        force,
        poll,
      })
      if (stale(token)) return
      sprintError = response.refreshError || response.message || ""
      if (response.status === "error" && sprint?.status === "ok") {
        sprint = { ...sprint, refreshing: !!response.refreshing }
        sprintError ||= "Could not refresh Sprint"
      } else sprint = response
      if (response.status !== "ok" || response.refreshing || sprintError) sprintAt = 0
      else if (!poll || !sprintAt) sprintAt = System.Now()
      if (response.refreshing) schedule()
    } catch {
      if (stale(token)) return
      sprintError = "Could not load Sprint. Check the Loom server and try again."
      sprintAt = 0
      if (sprint) sprint = { ...sprint, refreshing: false }
    } finally {
      if (!stale(token)) {
        loading = false
        notify()
      }
    }
  }
  async function readLists(force = false) {
    if (listing || disposed || (!force && loadedAt && System.Now() - loadedAt < 60000)) return
    const token = listEpoch
    listing = true
    listError = ""
    notify()
    try {
      const result = await data.rpc("githubPullRequests", { directories: directories() })
      if (token !== listEpoch) return
      if (result.status === "error" && lists?.status === "ok")
        listError = result.message || "Could not refresh pull requests"
      else lists = result
      if (result.status === "ok" && !result.partial) onResult?.([...result.prs, ...(result.requested || [])])
      loadedAt = result.status === "ok" ? System.Now() : 0
    } catch {
      if (token !== listEpoch) return
      listError = "Could not load pull requests. Check the Loom server and try again."
      loadedAt = 0
    } finally {
      if (token === listEpoch) {
        listing = false
        notify()
      }
    }
  }
  function reset() {
    epoch++
    stop()
    sprintAt = 0
    sprint = undefined
    loading = false
    sprintError = ""
    notify()
    if (watching()) void readSprint()
  }
  teams.Changed.Connect(reset)
  enabled.Changed.Connect(reset)
  ctx.FocusChanged.Connect((focused) => {
    if (focused && watching()) void readSprint(false, false, true)
  })
  Server.Connected.Connect((connected) => {
    listEpoch++
    listing = false
    lists = undefined
    loadedAt = 0
    listError = connected ? "" : "Disconnected from the Loom server."
    if (connected) reset()
    else {
      epoch++
      stop()
      loading = false
      sprint = undefined
      sprintAt = 0
      sprintError = "Disconnected from the Loom server."
      notify()
    }
  })
  ctx.Disposing.Connect(() => {
    disposed = true
    listEpoch++
    stop()
  })
  return {
    teams,
    enabled,
    reset,
    readLists,
    onLists: (/** @type {(rows:PullRequests["prs"])=>void} */ callback) => {
      onResult = callback
    },
    readSprint,
    snapshot: () => {
      changed.Version()
      return { sprint, lists, loading, listing, sprintError, listError, version }
    },
  }
}

module.exports = { createPrData }
