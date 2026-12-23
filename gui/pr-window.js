const { onLocalConnection } = require("./server-events")
// Desktop's deferred renderRow callbacks run outside the plugin's image
// context. Keep just the visible discussion and a buffer of nearby comments
// in the panel render. The surrounding column still owns the native scroll.
/** @typedef {import("./pr-scroll").Row} Row */
// Rows carry their own spacing, and the header sits above the scroll frame.
const gap = 0
const buffer = 480

// A pinned column takes no space. Rune reports its scroll range after layout
// and whenever the parent height changes (wrapping, folds and width changes).
/** @param {(height:number)=>void} measure */
function marker(measure) {
  const ui = require("@opencode/ui")
  const span = 131072
  return ui.col(
    {
      pin: { top: 0, bottom: 0, left: 0 },
      w: 0.1,
      scrollY: true,
      clip: true,
      onScroll: ({ maxY }) => {
        if (maxY && maxY < span) measure(span - maxY)
      },
    },
    [ui.box({ h: span, shrink: false }, [])],
  )
}

// Both spacers replace whole rows, including the gap between each pair. The
// parent supplies the single gap between a spacer and its visible neighbor.
/** @param {Row[]} rows @param {Map<string,number>} heights @param {number} top @param {number} viewport @param {number} target */
function windowRange(rows, heights, top, viewport, target) {
  const offsets = [0]
  for (let i = 0; i < rows.length; i++) offsets.push(offsets[i] + (heights.get(rows[i].id) ?? (i ? 90 : 0)) + gap)
  const total = offsets[rows.length] - gap
  const seek = target > 0 && target < rows.length
  const start = Math.max(0, Math.min(seek ? offsets[target + 1] - viewport : top, total - viewport))
  let first = 1,
    end = rows.length
  while (first + 1 < end && offsets[first + 1] < start - buffer) first++
  while (end > first + 1 && offsets[end - 1] > start + viewport + buffer) end--
  return { first, end, before: offsets[first] - offsets[1], after: offsets[rows.length] - offsets[end] }
}

/** @param {WindowContext} ctx @param {number} instance */
function discussionWindow(ctx, instance) {
  const changed = ctx.CreateSignal()
  /** @type {Map<string,number>} */
  const heights = new Map()
  let viewport = 720
  let top = 0
  let jump = -1
  let seeking = false
  /** @param {Row[]} rows @param {import("./pr-scroll").Position} position */
  return function render(rows, position) {
    const ui = require("@opencode/ui")
    changed.Version()
    // Deleted comments need no measurement history. Keep enough room for
    // temporary folds and filter changes without retaining every past ID.
    if (heights.size > Math.max(256, 2 * rows.length)) {
      const current = new Set(rows.map((r) => r.id))
      for (const id of heights.keys()) if (!current.has(id)) heights.delete(id)
    }
    const size = (/** @type {number} */ i) => heights.get(rows[i].id) ?? (i ? 90 : 0)
    const target = position.scrollToIndex
    if (jump !== position.jump) {
      jump = position.jump
      seeking = target > 0 && target < rows.length
    }
    if (target >= rows.length) seeking = false
    const { first, end, before, after } = windowRange(rows, heights, top, viewport, seeking ? target : 0)
    function update() {
      if (seeking) return
      let y = size(0) + gap + before
      const bottom = top + viewport
      const above = first > 1 && top < y + buffer / 3
      let last = first
      for (let i = first; i < end; i++) {
        if (y < bottom) last = i + 1
        y += size(i) + gap
      }
      if (above || (end < rows.length && y < bottom + buffer / 3)) changed.Fire()
      else position.onVisibleRows({ kind: "visible-rows", last })
    }
    const content = [
      marker((h) => {
        viewport = h
        update()
      }),
    ]
    if (before) content.push(ui.box({ h: before - gap, shrink: false }, []))
    for (let i = first; i < end; i++) {
      const row = rows[i]
      const nodes = row.render()
      nodes.push(
        marker((h) => {
          heights.set(row.id, h)
        }),
      )
      // Reveal the saved row's end on restore. For a file jump, show the
      // heading and some context, whether coming from above or below.
      if (seeking && target === i) {
        const height = jump ? Math.min(200, viewport / 2) : 1
        const pin = jump ? { left: 0, top: -16 } : { left: 0, bottom: 0 }
        nodes.push(
          ui.box({ pin, w: 1, h: height }, [
            ui.virtualList({
              // Rune remembers scrollToIndex by list key across surfaces.
              key: `loom-seek:${instance}:${jump}`,
              scrollY: false,
              w: "full",
              count: 1,
              estimatedRowHeight: height,
              version: 0,
              renderRow: () => ui.box({ h: height }, []),
              scrollToIndex: 0,
            }),
          ]),
        )
      }
      content.push(ui.col({ key: row.id, w: "full", gap, shrink: false }, nodes))
    }
    if (after) content.push(ui.box({ h: after - gap, shrink: false }, []))
    return {
      content,
      /** @param {UiEvent} event */
      onScroll(event) {
        position.onScroll(event)
        top = event.y ?? 0
        if (seeking && (top > 0 || first === 1)) seeking = false
        update()
      },
    }
  }
}
/** @param {WindowContext} ctx */
function discussionWindows(ctx) {
  let instance = 0
  /** @type {Map<string,ReturnType<typeof discussionWindow>>} */
  const recent = new Map()
  onLocalConnection(ctx, () => recent.clear())
  /** @param {string} key @param {Row[]} rows @param {import("./pr-scroll").Position} position */
  return (key, rows, position) => {
    const render = recent.get(key) ?? discussionWindow(ctx, ++instance)
    recent.delete(key)
    recent.set(key, render)
    if (recent.size > 8) recent.delete(recent.keys().next().value ?? "")
    return render(rows, position)
  }
}
module.exports = { discussionWindows, windowRange }
