const { savedValue } = require("./stores")
const { addSetting } = require("./settings-page")
/** @param {WindowContext} ctx */
function titleScroll(ctx) {
  const ui = require("@opencode/ui")
  const enabled = savedValue(ctx.services.Store, "marquee", { enabled: true })
  const changed = ctx.CreateSignal()
  const { App, I18n } = ctx.services
  /** @type {"out" | "end" | "back" | "start" | undefined} */
  let phase
  let period = 0
  let hovered = ""
  let group = ""
  /** @type {TaskHandle|undefined} */
  let timer
  // Rune hides the glyph but still lays out its 14-point box and 6-point
  // gap. Give that width back to the text until the pointer enters.
  /** @param {string} key @param {boolean} entered @param {string} [title] @param {string} [member] The row's folder group. */
  function reveal(key, entered, title, member = "") {
    if (!entered && hovered !== key) return
    const next = entered ? key : ""
    if (next === hovered) return
    cancel()
    hovered = next
    group = entered ? member : ""
    // Skip very short names, but allow even a few wide characters to scroll.
    if (
      entered &&
      title &&
      (title.length > 8 || /[^\x20-\x7e]/.test(title)) &&
      enabled.Get().enabled &&
      !App.ReducedMotion()
    ) {
      // Only the pace is estimated. Native layout determines the distance.
      period = Math.max(2, Array.from(title).length / 10)
      timer = task.delay(0.4, advance)
    }
    changed.Fire()
  }
  function advance() {
    phase = phase === "out" ? "end" : phase === "end" ? "back" : phase === "back" ? "start" : "out"
    // A native slide repeats. Settle on the aligned end while it is easing
    // to a stop, just before the loop would wrap back to its first frame.
    timer = task.delay(phase === "out" || phase === "back" ? period - 0.1 : 2, advance)
    changed.Fire()
  }
  function cancel() {
    timer?.cancel()
    timer = undefined
    phase = undefined
  }
  function stop() {
    const visible = !!phase
    cancel()
    if (visible) changed.Fire()
  }
  ctx.Disposing.Connect(cancel)
  ctx.FocusChanged.Connect((focused) => {
    if (!focused) reveal(hovered, false)
  })
  App.ReducedMotionChanged.Connect(stop)
  ctx.services.Sessions.RoutedChanged.Connect(stop)
  enabled.Changed.Connect(stop)
  addSetting(ctx, {
    id: "marquee",
    title: "Scroll long names on hover",
    keywords: "Loom sidebar marquee",
    render: () =>
      ui.switch({
        key: "loom-marquee",
        label: "Scroll long names on hover",
        checked: enabled.Get().enabled,
        onChange: () => enabled.Set({ enabled: !enabled.Get().enabled }),
      }),
  })
  /** @param {string} key @param {string} title @param {UiTextProps} style @param {number} [height] */
  function label(key, title, style, height = 22) {
    if (key !== hovered || !phase) return ui.text(title, { ...style, truncate: true, grow: 1, minW: 0 })
    const reverse = phase === "end" || phase === "back"
    const moving = phase === "out" || phase === "back"
    const forward = I18n.Direction() === "rtl" ? -1 : 1
    const sign = reverse ? -forward : forward
    // Rune slides by a fraction of the node's own width. Move one viewport
    // forward and one full title backward in sync: the net travel is just
    // the overflow. The inner row grows to fill spare room, so fitting text
    // stays still. Keys separate the sweeps from the stationary endpoints.
    return ui.row({ grow: 1, minW: 0, h: height, align: "center", clip: true }, [
      ui.row(
        {
          key: "title-" + phase,
          w: "full",
          justify: reverse ? "end" : "start",
          loop: moving ? `slide:${period}:${sign}:0` : undefined,
        },
        [
          ui.row({ grow: 1, loop: moving ? `slide:${period}:${-sign}:0` : undefined }, [
            ui.text(title, { ...style, grow: 1, noWrap: true }),
          ]),
        ],
      ),
    ])
  }
  return {
    label,
    reveal,
    margin: (/** @type {string} */ key) => (hovered === key ? 0 : -20),
    /** The folder group under the pointer. */
    group: () => group,
    version: () => changed.Version(),
  }
}
module.exports = { titleScroll }
