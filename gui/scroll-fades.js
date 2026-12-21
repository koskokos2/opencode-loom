// Keep the scroll owner and its row versions intact. Only the two edges
// depend on the scroll position, including after layout or a keyboard jump.
/** @param {number} offset @param {number} limit @param {number} threshold */
function edges(offset, limit, threshold) {
  if (!Number.isFinite(offset) || !Number.isFinite(limit) || limit <= threshold) return 0
  return (offset > threshold ? 1 : 0) | (limit - offset > threshold ? 2 : 0)
}

/** @param {WindowContext} ctx @param {Color} [background] @param {number} [start] @param {number} [end] */
function scrollFades(ctx, background = "bg-base", start = 14, end = 18) {
  const ui = require("@opencode/ui")
  const changed = ctx.CreateSignal()
  // Some panels share a renderer across saved PRs and tabs.
  /** @type {Map<string,number>} */
  const masks = new Map()

  /** @param {UiBoxProps|UiVirtualListProps} props @param {(onScroll:UiHandler)=>UiNode} build */
  function viewport(props, build) {
    changed.Version()
    const { key = "list", w, h, minW, minH, maxH, grow, shrink, onScroll } = props
    const visible = masks.get(key) ?? 0
    const horizontal = "scrollX" in props && props.scrollX
    const content = build((event) => {
      const next = horizontal ? edges(event.x ?? 0, event.maxX ?? 0, 1) : edges(event.y ?? 0, event.maxY ?? 0, 2)
      if (next !== (masks.get(key) ?? 0)) {
        if (next) {
          if (masks.size >= 64 && !masks.has(key)) masks.delete(masks.keys().next().value ?? "")
          masks.set(key, next)
        } else masks.delete(key)
        changed.Fire()
      }
      onScroll?.(event)
    })
    const children = [content]
    if (visible) {
      const color = ctx.services.Theme.Resolve(background)
      const gradient = [ui.hex(color), ui.hex(color.slice(0, 7) + "00")]
      if (visible & 1)
        children.push(
          ui.box(
            {
              key: key + "-fade-start",
              gradient,
              angle: horizontal ? 90 : 180,
              ...(horizontal
                ? { w: start, pin: { left: 0, top: 0, bottom: 0 } }
                : { h: start, pin: { top: 0, left: 0, right: 0 } }),
            },
            [],
          ),
        )
      if (visible & 2)
        children.push(
          ui.box(
            {
              key: key + "-fade-end",
              gradient,
              angle: horizontal ? 270 : 0,
              ...(horizontal
                ? { w: end, pin: { right: 0, top: 0, bottom: 0 } }
                : { h: end, pin: { bottom: 0, left: 0, right: 0 } }),
            },
            [],
          ),
        )
    }
    return ui.col({ w, h, minW, minH, maxH, grow, shrink, clip: true }, children)
  }
  return {
    /** @param {UiVirtualListProps} props */
    list: (props) => viewport(props, (onScroll) => ui.virtualList({ ...props, onScroll })),
    // Rune delivers offset notifications on primitive rows and columns.
    /** @param {UiBoxProps} props @param {UiNode[]} children */
    frame: (props, children) =>
      viewport(props, (onScroll) => (props.scrollX ? ui.row : ui.col)({ ...props, w: "full", onScroll }, children)),
  }
}
module.exports = { scrollFades, edges }
