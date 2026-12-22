// Desktop keeps the first visible row in place by its row key and scrolls
// whenever scrollToIndex changes. A row's index also changes when rows above
// it fold, move or load, so pass an index only while revealing a row, and move
// the anchor's key to a neighbour when the anchor itself moves or goes away.

// Long enough for Desktop to lay out the list. Clearing the index afterwards
// lets the same number reveal another row later.
const REVEAL_SECONDS = 0.25
const TOP = 2

/** @typedef {{keys:string[],first:number,last:number,top:boolean}} Place */
/** @typedef {{filter:string,narrowed:boolean,active?:string,match?:string,known:(key:string)=>boolean}} TreeState */

// The longest run of rows that kept their relative order. The rest moved
// around them.
/** @param {string[]} previous @param {Map<string,number>} next @returns {Set<string>} */
function settled(previous, next) {
  const rows = previous.filter((key) => next.has(key))
  const at = rows.map((key) => next.get(key) ?? 0)
  /** @type {number[]} */
  const ends = []
  const before = rows.map(() => -1)
  for (let i = 0; i < rows.length; i++) {
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (at[ends[middle]] < at[i]) low = middle + 1
      else high = middle
    }
    if (low) before[i] = ends[low - 1]
    ends[low] = i
  }
  /** @type {Set<string>} */
  const result = new Set()
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) result.add(rows[i])
  return result
}

/** @param {Place} from @param {string[]} keys @param {Map<string,number>} next */
function anchorRow(from, keys, next) {
  if (from.top) return keys.at(0)
  const kept = settled(from.keys, next)
  return (
    from.keys.slice(from.first).find((key) => kept.has(key)) ??
    from.keys.slice(0, from.first).findLast((key) => kept.has(key))
  )
}

/** @param {()=>void} changed */
function treeScroll(changed) {
  /** @type {string[]} */
  let keys = []
  /** @type {Map<string,string>} */
  const hostKeys = new Map()
  let serial = 0
  let first = 0
  let last = 0
  let y = 0
  let mounted = false
  let filter = ""
  let narrowed = false
  /** @type {string|undefined} */
  let active
  /** @type {string|undefined} */
  let match
  // The place to return to after a search, an activity filter or a remount.
  /** @type {Place|undefined} */
  let saved
  /** @type {string|undefined} */
  let wanted
  /** @type {string|undefined} */
  let target
  let emitted = false
  let stale = false
  /** @type {TaskHandle|undefined} */
  let timer
  const hostKey = (/** @type {string} */ key) => hostKeys.get(key) ?? key
  /** @returns {Place} */
  const place = () => ({ keys, first, last, top: y <= TOP })

  /** @param {string|undefined} key */
  function aim(key) {
    target = key
    timer?.cancel()
    timer = task.delay(stale ? 0.03 : REVEAL_SECONDS, () => {
      timer = undefined
      if (stale) {
        stale = false
        aim(target)
      } else target = undefined
      changed()
    })
  }
  /** @param {string[]} rows @param {Place} from */
  function arrange(rows, from) {
    const next = new Map(rows.map((key, i) => [key, i]))
    const held = keys.at(first)
    const anchor = mounted ? anchorRow(from, rows, next) : undefined
    const position = held === undefined ? undefined : hostKey(held)
    for (const key of hostKeys.keys()) if (!next.has(key)) hostKeys.delete(key)
    if (anchor !== undefined && position !== undefined && anchor !== held) {
      if (held !== undefined && next.has(held)) hostKeys.set(held, `${held}\n${++serial}`)
      hostKeys.set(anchor, position)
    }
    // A removed row can come back while a neighbour still holds its key.
    const taken = new Set(hostKeys.values())
    for (const key of rows) if (!hostKeys.has(key) && taken.has(key)) hostKeys.set(key, `${key}\n${++serial}`)
    const span = last - first
    keys = rows
    first = (anchor !== undefined && next.get(anchor)) || 0
    last = Math.min(rows.length, first + span)
  }
  /** @param {string[]} rows @param {TreeState} state */
  function update(rows, state) {
    const away = !!state.filter || state.narrowed
    const wasAway = !!filter || narrowed
    const typed = state.filter !== filter
    const returning = wasAway && !away
    if (away && !wasAway && mounted) saved = place()
    if (state.active !== active) {
      active = state.active
      wanted = active
    }
    const sought = typed || state.match !== match
    filter = state.filter
    narrowed = state.narrowed
    match = state.match
    if (!rows.length) {
      detach()
      return
    }
    const entering = away && (typed || !wasAway || !mounted)
    const changedRows = rows.length !== keys.length || rows.some((key, i) => key !== keys[i])
    if (changedRows || returning || !mounted) {
      const from = returning && saved ? saved : place()
      arrange(rows, entering ? { ...from, top: true } : from)
    }
    if (!mounted) {
      mounted = true
      y = 0
      first = 0
      if (!away && saved && !saved.top) aim(saved.keys.slice(0, saved.last).findLast((key) => rows.includes(key)))
    }
    if (!away) saved = undefined
    // New results start at the top, including the first match's headers.
    if (entering) aim(rows[0])
    else if (filter) {
      if (sought && match) aim(match)
    } else if (wanted) {
      if (rows.includes(wanted)) {
        aim(wanted)
        wanted = undefined
      } else if (!away && state.known(wanted)) wanted = undefined
    }
  }
  // Desktop drops the offset of a list that leaves the window, but remembers
  // the last index it revealed.
  function detach() {
    if (!mounted) return
    if (!filter && !narrowed) saved = place()
    mounted = false
    if (emitted) stale = true
  }
  return {
    update,
    detach,
    /** Reveals the row now, or once it's listed. @param {string} key */
    reveal(key) {
      wanted = key
      changed()
    },
    /** Forgets the place, so the next opening reveals the open session. */
    reset() {
      detach()
      saved = undefined
      active = undefined
    },
    index() {
      const found = target === undefined || stale ? -1 : keys.indexOf(target)
      emitted = found >= 0
      return emitted ? found : undefined
    },
    /** Whether the row is on screen. @param {number} i */
    shows: (i) => last <= first || (i >= first && i <= last),
    rowKey: (/** @type {number} */ i) => hostKey(keys[i]),
    /** @param {UiEvent} e */
    onVisibleRows(e) {
      if (!mounted) return
      if (e.first !== undefined) first = e.first
      if (e.last !== undefined) last = e.last
    },
    /** @param {UiEvent} e */
    onScroll(e) {
      if (mounted && e.y !== undefined && Number.isFinite(e.y)) y = e.y
    },
    dispose: () => timer?.cancel(),
  }
}
module.exports = { treeScroll, settled }
