const { savedValue } = require("./stores")
const { addSetting } = require("./settings-page")

const SPAN = 4096

/** @param {WindowContext} ctx */
function titleScroll(ctx) {
  const ui = require("@opencode/ui")
  const enabled = savedValue(ctx.services.Store, "marquee", { enabled: true })
  const changed = ctx.CreateSignal()
  const { App, I18n, System } = ctx.services
  /** @type {"out" | "end" | "back" | "start" | undefined} */
  let phase
  let period = 0
  let hovered = ""
  let group = ""
  /** The lines of the hovered row whose text is wider than its room. @type {Set<string>} */
  const wide = new Set()
  let visit = ""
  /** @type {TaskHandle|undefined} */
  let timer
  const scrolls = () => enabled.Get().enabled && !App.ReducedMotion()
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
    wide.clear()
    visit = System.RandomId()
    // Skip very short names, but allow even a few wide characters to scroll.
    if (entered && title && (title.length > 8 || /[^\x20-\x7e]/.test(title)) && scrolls()) {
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
  // Rows carry a tooltip only while names stay still, so they redraw even with nothing moving.
  function redraw() {
    cancel()
    changed.Fire()
  }
  ctx.Disposing.Connect(cancel)
  ctx.FocusChanged.Connect((focused) => {
    if (!focused) reveal(hovered, false)
  })
  App.ReducedMotionChanged.Connect(redraw)
  ctx.services.Sessions.RoutedChanged.Connect(stop)
  enabled.Changed.Connect(redraw)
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
  /** Reports whether a line overflows, from the scroll range Rune gives after layout. The span keeps that range above
   * zero, so text that fits is reported too. Rune remembers a key's range and reports only changes, so each hover
   * needs its own key. @param {string} line @param {string} title @param {UiTextProps} style */
  function gauge(line, title, style) {
    return ui.row(
      {
        key: "loom-title-fit-" + visit + line,
        pin: { left: 0, right: 0, top: 0 },
        h: 0.1,
        scrollX: true,
        clip: true,
        onScroll: ({ maxX }) => {
          if (maxX === undefined || !line.startsWith(hovered + "\n")) return
          const over = maxX - SPAN > 0.01
          if (over === wide.has(line)) return
          if (over) wide.add(line)
          else wide.delete(line)
          if (phase) changed.Fire()
        },
      },
      [
        ui.text(title, { size: style.size, weight: style.weight, noWrap: true, shrink: false }),
        ui.box({ w: SPAN, shrink: false, h: 0.1 }, []),
      ],
    )
  }
  /** @param {string} key @param {string} title @param {UiTextProps} style @param {number} [height] */
  function label(key, title, style, height = 22) {
    const line = key + "\n" + height
    const live = key === hovered && scrolls()
    // Text that fits must not join the sweep: the two slides below cancel out only to within a fraction of a pixel,
    // which makes still letters shimmer.
    if (!live || !phase || !wide.has(line))
      // The row stays at rest too, so the text doesn't shift when the pointer enters.
      return ui.row({ grow: 1, minW: 0, h: height, align: "center" }, [
        ui.text(title, { ...style, truncate: true, grow: 1, minW: 0 }),
        ...(live ? [gauge(line, title, style)] : []),
      ])
    const reverse = phase === "end" || phase === "back"
    const moving = phase === "out" || phase === "back"
    const forward = I18n.Direction() === "rtl" ? -1 : 1
    const sign = reverse ? -forward : forward
    // Rune slides by a fraction of the node's own width. Move one viewport
    // forward and one full title backward in sync: the net travel is just
    // the overflow. Keys separate the sweeps from the stationary endpoints.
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
      gauge(line, title, style),
    ])
  }
  return {
    label,
    reveal,
    margin: (/** @type {string} */ key) => (hovered === key ? 0 : -20),
    /** A name's tooltip, for when hovering doesn't scroll it. */
    help: (/** @type {string} */ title) => (scrolls() ? undefined : title),
    /** The folder group under the pointer. */
    group: () => group,
    version: () => changed.Version(),
  }
}
module.exports = { titleScroll }
