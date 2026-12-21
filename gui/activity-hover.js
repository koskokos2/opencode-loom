const ui = require("@opencode/ui")

// Native popovers take focus and intercept clicks outside the card. Use the
// non-modal window layer while hovering and reserve popovers for pinned cards.
/** @param {WindowContext} ctx @param {()=>boolean} enabled @param {(id:string)=>UiNode} render */
function activityHover(ctx, enabled, render) {
  const { Dialog, Popover, Sessions, I18n } = ctx.services
  const changed = ctx.CreateSignal()
  const resized = ctx.CreateSignal()
  let available = 0
  /** @type {TaskHandle|undefined} */
  let timer
  let over = ""
  let visible = ""
  let width = 226
  let top = 0
  let right = false
  let height = 220
  let first = 0
  let offset = 0
  /** @type {Map<string,number>} */
  const heights = new Map()
  function cancel() {
    timer?.cancel()
    timer = undefined
  }
  function hide() {
    cancel()
    over = ""
    if (!visible) return
    visible = ""
    changed.Fire()
  }
  function leave() {
    cancel()
    over = ""
    if (visible) timer = task.delay(0.18, hide)
  }
  /** @param {string} id @param {boolean} entered @param {TreeRow[]} rows @param {number} index @param {number} inset @param {number} span @param {boolean} docked */
  function row(id, entered, rows, index, inset, span, docked) {
    if (!entered) {
      if (over === id) leave()
      return
    }
    if (!enabled() || Dialog.AnyOpen() || Popover.IsOpen("activity-card")) return
    hide()
    over = id
    timer = task.delay(0.4, () => {
      if (over !== id || !enabled() || Dialog.AnyOpen() || Popover.IsOpen("activity-card")) return
      // onVisibleRows gives the first visible row, even after jumping to a
      // distant session. Sum just the visible part of the variable-height list.
      let y = inset
      for (let i = Math.min(first, index); i < index; i++) y += heights.get(rows[i].key) ?? 30
      top = y - 12 - (first ? 0 : offset)
      right = docked
      width = span
      visible = id
      changed.Fire()
    })
  }
  ctx.AddSlot({
    at: "window.overlay",
    id: "activity-hover",
    render: (_, bounds) => {
      changed.Version()
      // The popover renderer doesn't receive window bounds. Share the
      // overlay height so pinned cards can keep their actions on screen too.
      if (bounds.height && available !== bounds.height) {
        available = bounds.height
        resized.Fire()
      }
      if (!visible || !bounds.width || !bounds.height || Dialog.AnyOpen()) return null
      const x = Math.min(width + (right ? 10 : 11) + 8, bounds.width - 328)
      const y = Math.max(8, Math.min(right ? bounds.height + top : top, bounds.height - height - 8))
      return ui.col(
        {
          key: "loom-agent-hover",
          pin: { top: y, ...(right !== (I18n.Direction() === "rtl") ? { right: x } : { left: x }) },
          w: 320,
          radius: 12,
          shadow: "floating",
          onHover: ({ entered }) => (entered ? cancel() : leave()),
        },
        [
          render(visible),
          ui.col(
            {
              pin: { top: 0, bottom: 0, left: 0 },
              w: 0.1,
              scrollY: true,
              clip: true,
              onScroll: ({ maxY }) => {
                if (!maxY) return
                const next = Math.ceil(1024 - maxY)
                if (next > 0 && height !== next) {
                  height = next
                  changed.Fire()
                }
              },
            },
            [ui.box({ h: 1024, shrink: false }, [])],
          ),
        ],
      )
    },
  })
  ctx.FocusChanged.Connect((focused) => {
    if (!focused) hide()
  })
  Sessions.RoutedChanged.Connect(hide)
  ctx.Disposing.Connect(cancel)
  return {
    /** @param {TreeRow[]} rows @param {number} i @param {number} inset @param {number} span @param {boolean} docked */
    handler(rows, i, inset, span, docked) {
      return (/** @type {boolean} */ entered) => row(rows[i].item?.id ?? "", entered, rows, i, inset, span, docked)
    },
    hide,
    bodyHeight() {
      resized.Version()
      // Reserve 104 points for a two-line title, actions, padding and gaps,
      // plus 8 points of window margin on each side.
      return available ? Math.min(320, Math.max(0, available - 120)) : 320
    },
    heights,
    /** @param {UiEvent} event */
    range(event) {
      first = event.first ?? 0
    },
    /** @param {UiEvent} event */
    scroll(event) {
      if (offset !== (event.y ?? 0)) hide()
      offset = event.y ?? 0
    },
  }
}
module.exports = { activityHover }
