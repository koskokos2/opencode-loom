const { savedValue } = require("./stores")
const { prKey } = require("./generated/pr-queue")
const { readQueues, keepStatuses, sprintStatuses, patchRows } = require("./pr-lists")
const { mergeTracker } = require("./pr-merges")
const { onLocalConnection } = require("./server-events")

const RECONNECT_READ_MS = 60_000
const OPENED_READ_MS = 3 * 60_000
const BACKGROUND_READ_MS = 5 * 60_000

// Both PR surfaces subscribe to the same load. A view can close while Linear
// registers its tools; only a visible Sprint view should ask for another page.
/** Reads the lists without being asked: once the sidebar has shown that gh works, after a reconnect, when Sessions opens
 * and every few minutes in the window in use. A failed read waits as long as any other.
 * @param {WindowContext} ctx @param {TreeData} data @param {{needed:()=>boolean,busy:()=>boolean,age:()=>number,read:()=>void,changed:()=>void}} lists */
function backgroundRead(ctx, data, lists) {
  const { System, Server } = ctx.services
  let wanted = true
  let focused = true
  let signedIn = false
  let lastRead = 0
  let reconnectedAt = -Infinity
  /** @type {TaskHandle|undefined} */
  let timer
  function stop() {
    timer?.cancel()
    timer = undefined
  }
  ctx.Disposing.Connect(stop)
  ctx.FocusChanged.Connect((value) => {
    focused = value
  })
  return {
    waiting: () => !!timer,
    /** @param {Pick<BranchPr,"repo">[]} rows */
    branchesRead(rows) {
      // No PRs at all looks the same as a signed-out gh, except that only a real answer counts as a read.
      const last = data.rpc.lastPrRead()
      signedIn = rows.length > 0 || last !== lastRead
      lastRead = last
      if (!signedIn) wanted = true
      if (!signedIn || timer || lists.busy()) return
      const first = wanted && lists.needed()
      wanted = false
      if (first || (focused && lists.age() >= BACKGROUND_READ_MS)) lists.read()
    },
    opened() {
      if (signedIn && !timer && !lists.busy() && Server.IsLive() && lists.age() >= OPENED_READ_MS) lists.read()
    },
    /** @param {boolean} connected */
    connection(connected) {
      stop()
      wanted = true
      if (!connected || !signedIn) return
      // A connection that keeps dropping mustn't use up GitHub's search limit.
      const wait = Math.max(0, RECONNECT_READ_MS - (System.Now() - reconnectedAt))
      timer = task.delay(wait / 1000, () => {
        timer = undefined
        reconnectedAt = System.Now()
        if (lists.needed()) lists.read()
        lists.changed()
      })
    },
    /** @param {PullRequests["status"]} status */
    answered(status) {
      if (status !== "error") signedIn = status === "ok"
    },
  }
}
/** @param {WindowContext} ctx @param {TreeData} data @param {()=>boolean} watching */
function createPrData(ctx, data, watching) {
  const { Store, System } = ctx.services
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
  let repeatSprint = false
  let listing = false
  let repeatList = false
  // Whether the person asked for the read under way. Any other keeps quiet over a loaded list, so that no status line
  // moves the rows.
  let listAsked = false
  let sprintAsked = false
  function finishList() {
    listing = false
    pendingStatuses = 0
    if (repeatList) return void readLists(true, listAsked)
    listAsked = false
    notify()
  }
  let pendingStatuses = 0
  let sprintAt = 0
  let loadedAt = 0
  let triedAt = -Infinity
  let sprintError = ""
  // Also while the list from before gh was signed out is still shown.
  let sprintSignedOut = false
  let listError = ""
  let epoch = 0
  let listEpoch = 0
  /** @type {((rows:PullRequests["prs"])=>void)|undefined} */
  let onResult
  // What the PR panel read while a list was loading. The list may have been answered earlier, so these go on top.
  /** @type {Map<string,{pr:import("./pr-history").Detail,waiting:number,order:number}>} */
  const panelReads = new Map()
  let order = 0
  /** @template {PullRequests["prs"][number]} T @param {T[]} rows @param {number} since */
  function overlay(rows, since) {
    for (const read of panelReads.values()) if (read.order > since) rows = patchRows(rows, read.pr, read.waiting)
    return rows
  }
  /** @param {PullRequests} read @param {number} since @returns {PullRequests} */
  const overlayLists = (read, since) => ({
    ...read,
    prs: overlay(read.prs, since),
    requested: read.requested && overlay(read.requested, since),
  })
  /** @param {Sprint} read @param {number} since @returns {Sprint} */
  const overlaySprint = (read, since) => ({
    ...read,
    tickets: read.tickets.map((ticket) => ({ ...ticket, prs: overlay(ticket.prs, since) })),
  })
  let disposed = false
  const stale = (/** @type {number} */ token) => disposed || token !== epoch
  function notify() {
    if (disposed) return
    version++
    changed.Fire()
  }
  const merges = mergeTracker(ctx, data.rpc, notify)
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
  function finishSprint() {
    loading = false
    if (repeatSprint && watching()) return void readSprint(true)
    if (repeatSprint) sprintAt = 0
    // A refresh that is still filling in goes on with the next poll.
    if (!sprint?.refreshing) sprintAsked = false
    notify()
  }
  /** @param {boolean} [force] @param {boolean} [poll] @param {boolean} [recheck] @param {boolean} [waited] The person
   * asked for this read. Without `force`, that counts only while there's no list to show them. */
  async function readSprint(force = false, poll = false, recheck = false, waited = false) {
    if (disposed || !enabled.Get().shown) return
    const asked = waited && (force || sprint?.status !== "ok")
    if (asked && !sprintAsked && (loading || sprint?.refreshing)) {
      sprintAsked = true
      notify()
    }
    // A review can finish while the previous snapshot is still loading.
    if (loading) {
      if (force) repeatSprint = true
      return
    }
    if (!force && !poll && sprint?.refreshing) return schedule()
    if (!force && !poll && sprintAt && System.Now() - sprintAt < 60000) {
      if (!recheck) return
      // A different window may have signed out. Recheck the account while
      // allowing both the server and gh to reuse the warm result.
      poll = true
    }
    stop()
    const token = epoch
    const since = order
    repeatSprint = false
    loading = true
    sprintAsked ||= asked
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
      sprintSignedOut = response.status === "logged-out"
      if (["error", "logged-out", "missing"].includes(response.status) && sprint?.status === "ok") {
        sprint = { ...sprint, refreshing: !!response.refreshing }
        sprintError ||= "Could not refresh Sprint"
      } else sprint = response.status === "ok" ? overlaySprint(keepStatuses(response, sprint, lists), since) : response
      if (response.status !== "ok" || response.refreshing || sprintError) sprintAt = 0
      else if (!poll || !sprintAt) sprintAt = System.Now()
      if (response.refreshing) schedule()
      else if (response.status === "ok" && watching()) {
        notify()
        try {
          const filled = await sprintStatuses(data.rpc, sprint, lists, () => stale(token) || !watching())
          if (!stale(token)) sprint = overlaySprint(filled, since)
        } catch {
          if (!stale(token)) sprintError ||= "Could not refresh Sprint checks and reviews."
        }
      }
    } catch {
      if (stale(token)) return
      sprintError = "Could not load Sprint. Check the Loom server and try again."
      sprintSignedOut = false
      sprintAt = 0
      if (sprint) sprint = { ...sprint, refreshing: false }
    } finally {
      if (!stale(token)) finishSprint()
    }
  }
  /** @param {boolean} [force] @param {boolean} [waited] As for `readSprint`. */
  async function readLists(force = false, waited = false) {
    const asked = waited && (force || lists?.status !== "ok")
    if (listing && force) repeatList = true
    if (listing && asked && !listAsked) {
      listAsked = true
      notify()
    }
    if (listing || disposed || (!force && loadedAt && System.Now() - loadedAt < 60000)) return
    repeatList = false
    const token = ++listEpoch
    const since = order
    triedAt = System.Now()
    listing = true
    listAsked = asked
    pendingStatuses = 0
    const unavailable = !!lists && lists.status !== "ok"
    /** @type {PullRequests|undefined} */
    let early
    notify()
    try {
      const result = await readQueues(
        data.rpc,
        directories(),
        lists,
        () => token !== listEpoch,
        (partial, count) => {
          pendingStatuses = count
          // Rows without their checks would change groups now and again once those arrive.
          if (!listAsked && lists?.status === "ok") early = partial
          else lists = overlayLists(partial, since)
          notify()
        },
      )
      if (!result || token !== listEpoch) return
      background.answered(result.status)
      if (result.status === "error" && lists?.status === "ok")
        listError = result.message || "Could not refresh pull requests"
      else {
        lists = result.status === "ok" ? overlayLists(result, since) : result
        listError = (result.status === "ok" && result.message) || ""
      }
      // The sidebar's own read of branch PRs may have stopped while gh was signed out.
      if (result.status === "ok" && unavailable) data.refreshBranches()
      if (result.status === "ok" && !result.partial) onResult?.([...lists.prs, ...(lists.requested || [])])
      if (result.status === "ok" && !result.partial) void merges.refresh()
      loadedAt = result.status === "ok" && !listError ? System.Now() : 0
    } catch (cause) {
      if (token !== listEpoch) return
      if (early) lists = overlayLists(early, since)
      listError = pendingStatuses
        ? "Could not refresh checks and reviews. " + (cause instanceof Error ? cause.message : "")
        : "Could not load pull requests. Check the Loom server and try again."
      loadedAt = 0
    } finally {
      if (token === listEpoch) finishList()
    }
  }
  /** @param {import("./pr-history").Detail} pr @param {number} waiting */
  function apply(pr, waiting) {
    if (!listing && !loading) panelReads.clear()
    else panelReads.set(prKey(pr), { pr, waiting, order: ++order })
    if (lists?.status === "ok")
      lists = {
        ...lists,
        prs: patchRows(lists.prs, pr, waiting),
        requested: lists.requested && patchRows(lists.requested, pr, waiting),
      }
    if (sprint?.status === "ok")
      sprint = {
        ...sprint,
        tickets: sprint.tickets.map((ticket) => ({ ...ticket, prs: patchRows(ticket.prs, pr, waiting) })),
      }
    notify()
  }
  function reset() {
    epoch++
    stop()
    sprintAt = 0
    sprint = undefined
    loading = sprintAsked = sprintSignedOut = false
    sprintError = ""
    notify()
    if (watching()) void readSprint()
  }
  const background = backgroundRead(ctx, data, {
    needed: () => lists?.status !== "ok",
    busy: () => listing,
    age: () => System.Now() - triedAt,
    read: () => void readLists(),
    changed: notify,
  })
  teams.Changed.Connect(reset)
  enabled.Changed.Connect(reset)
  ctx.FocusChanged.Connect((focused) => {
    if (focused && watching()) void readSprint(false, false, true)
  })
  onLocalConnection(ctx, (connected) => {
    listEpoch++
    listing = listAsked = false
    pendingStatuses = 0
    // A signed-out or missing gh stays so until a read says otherwise, and none may come soon.
    if (lists?.status !== "logged-out" && lists?.status !== "missing") lists = undefined
    loadedAt = 0
    listError = connected ? "" : "Disconnected from the Loom server."
    background.connection(connected)
    if (connected) reset()
    else {
      epoch++
      stop()
      loading = sprintAsked = sprintSignedOut = false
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
    merges,
    apply,
    teams,
    enabled,
    reset,
    readLists,
    onLists: (/** @type {(rows:PullRequests["prs"])=>void} */ callback) => {
      onResult = callback
    },
    readSprint,
    branchesRead: background.branchesRead,
    opened: background.opened,
    snapshot: () => {
      changed.Version()
      const waiting = background.waiting()
      return {
        sprint,
        lists,
        loading,
        listing,
        waiting,
        listAsked,
        sprintAsked,
        sprintSignedOut,
        pendingStatuses,
        sprintError,
        listError,
        // Repositories left out aren't a failure: nothing is missing that reading again would bring.
        listNotice: (!listError && lists?.status === "ok" && lists.notice) || "",
        version,
      }
    },
  }
}

module.exports = { createPrData }
