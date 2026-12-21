// Sidebar and dialog slots lack bounds. Rune reports the scroll range
// after layout and on resize. A pinned, empty row takes no space in flow.
/** @param {WindowContext} ctx @param {number} initial */
function measureWidth(ctx, initial) {
  const ui = require("@opencode/ui")
  const changed = ctx.CreateSignal()
  const span = 4096
  let width = initial
  return {
    get() {
      changed.Version()
      return width
    },
    /** @param {string} key */
    marker(key) {
      return ui.row(
        {
          key,
          pin: { left: 0, right: 0, top: 0 },
          h: 0.1,
          scrollX: true,
          clip: true,
          onScroll: ({ maxX }) => {
            if (maxX === undefined) return
            const next = Math.floor(span - maxX)
            if (next > 0 && next !== width) {
              width = next
              changed.Fire()
            }
          },
        },
        [ui.box({ w: span, shrink: false, h: 0.1 }, [])],
      )
    },
  }
}
module.exports = { measureWidth }
