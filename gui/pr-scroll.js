/** @typedef {{tab:string,anchor?:string,top:number,offset:number}} Spot */
/** @typedef {{id:string,path?:string,reply?:string,render:()=>ReturnType<typeof import("@opencode/ui").col>[]}} Row */
/** @typedef {ReturnType<ReturnType<ReturnType<typeof scrollMemory>["position"]>>} Position */
/** @param {unknown} value @returns {value is Spot} */
function validSpot(value) {
  return (
    !!value &&
    typeof value === "object" &&
    "tab" in value &&
    typeof value.tab === "string" &&
    "top" in value &&
    typeof value.top === "number" &&
    Number.isFinite(value.top) &&
    value.top >= 0 &&
    (!("anchor" in value) || typeof value.anchor === "string") &&
    "offset" in value &&
    Number.isFinite(value.offset)
  )
}
/** @param {Spot|undefined} spot @param {Row[]} rows */
function indexOfSpot(spot, rows) {
  if (!spot?.top) return 0
  const found = rows.findIndex((row) => row.id === spot.anchor)
  return found >= 0 ? found : Math.min(rows.length - 1, Math.floor(spot.top / 90) + 4)
}
/** @param {WindowContext} ctx @param {StoreValue<{list:import("./pr-reading").Saved[]}>} store */
function scrollMemory(ctx, store) {
  /** @type {{key:string,pr:string,spot:Spot,initial:unknown[]}|undefined} */
  let pending
  /** @type {TaskHandle|undefined} */
  let timer
  function flush() {
    timer?.cancel()
    timer = undefined
    if (!pending) return
    const { key, pr, spot, initial } = pending
    pending = undefined
    const rows = store.Get().list
    const saved = rows.find((r) => r.key === key)
    if (saved && saved.pr.toLowerCase() !== pr) return
    // The first scroll in a migrated queue preview must retain other tabs.
    const spots = (saved?.spots ?? initial).filter(validSpot).filter((s) => s.tab !== spot.tab)
    spots.push(spot)
    store.Set({
      list: [
        ...rows.filter((r) => r.key !== key),
        { key, pr, tab: saved?.tab || spot.tab, spots: spots.slice(-4) },
      ].slice(-400),
    })
  }
  ctx.Disposing.Connect(flush)
  /** @param {string} key @param {string} pr @param {string} tab @param {unknown[]} spots */
  function position(key, pr, tab, spots) {
    const saved = spots.filter(validSpot).find((s) => s.tab === tab)
    let top = saved?.top || 0
    let anchor = saved?.anchor
    let target = -1
    let jump = 0
    let restoringUntil = 0
    const restoring = () => restoringUntil > 0 && ctx.services.System.Now() < restoringUntil
    function save() {
      if (pending && (pending.key !== key || pending.pr !== pr || pending.spot.tab !== tab)) flush()
      pending = { key, pr, spot: { tab, top, anchor, offset: 0 }, initial: spots }
      timer?.cancel()
      timer = task.delay(0.35, () => {
        timer = undefined
        flush()
      })
    }
    /** @param {Row[]} rows */
    function props(rows) {
      if (target < 0) {
        target = indexOfSpot(saved, rows)
        // Revealing a row and measuring Markdown cause several automatic
        // scroll events. Saving them walks the anchor forward on each launch.
        if (target > 0) restoringUntil = ctx.services.System.Now() + 450
      }
      return {
        scrollToIndex: target,
        jump,
        /** @param {UiEvent} e */
        onScroll(e) {
          if (restoring() || e.y === undefined || !Number.isFinite(e.y) || top === e.y) return
          top = Math.max(0, e.y)
          save()
        },
        /** @param {UiEvent} e */
        onVisibleRows(e) {
          const last = e.last && rows[e.last - 1]
          if (restoring() || !last || anchor === last.id) return
          anchor = last.id
          if (top) save()
        },
      }
    }
    props.jump = (/** @type {number} */ index) => {
      jump++
      target = index
      restoringUntil = 0
    }
    return props
  }
  return { position, flush }
}
module.exports = { scrollMemory, indexOfSpot, validSpot }
