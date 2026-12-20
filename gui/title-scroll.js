const { savedValue } = require("./stores")
/** @param {WindowContext} ctx */
function titleScroll(ctx) {
  const ui = require("@opencode/ui")
  const enabled = savedValue(ctx.services.Store, "marquee", { enabled: true })
  const changed = ctx.CreateSignal()
  let id = "",
    offset = 0
  let hovered = ""
  // Rune hides the glyph but still lays out its 14-point box and 6-point
  // gap. Give that width back to the text until the pointer enters.
  /** @param {string} key @param {boolean} entered */
  function reveal(key, entered) {
    if (!entered && hovered !== key) return
    const next = entered ? key : ""
    if (next === hovered) return
    hovered = next
    changed.Fire()
  }
  /** @type {TaskHandle|undefined} */
  let timer
  function stop() {
    timer?.cancel()
    id = ""
    if (offset) {
      offset = 0
      changed.Fire()
    }
  }
  ctx.Disposing.Connect(stop)
  ctx.FocusChanged.Connect((focused) => {
    if (!focused) {
      reveal(hovered, false)
      stop()
    }
  })
  ctx.services.Sessions.RoutedChanged.Connect(stop)
  enabled.Changed.Connect(stop)
  ctx.AddSetting({
    id: "marquee",
    title: "Scroll long session titles on hover",
    keywords: "Loom sidebar marquee",
    render: () =>
      ui.switch({
        key: "loom-marquee",
        label: "Scroll long titles",
        checked: enabled.Get().enabled,
        onChange: () => enabled.Set({ enabled: !enabled.Get().enabled }),
      }),
  })
  /** @param {Item} item @param {boolean} entered */
  function hover(item, entered) {
    if (!entered) {
      if (id === item.id) stop()
      return
    }
    stop()
    if (!enabled.Get().enabled || item.title.length < 30) return
    id = item.id
    const end = Math.min(160, Array.from(item.title).length - 16)
    function move() {
      if (offset >= end) return stop()
      offset++
      changed.Fire()
      timer = task.delay(offset === end ? 1.2 : 0.15, move)
    }
    timer = task.delay(0.85, move)
  }
  return {
    hover,
    reveal,
    margin: (/** @type {string} */ key) => (hovered === key ? 0 : -20),
    version: () => changed.Version(),
    title: (/** @type {Item} */ item) =>
      id === item.id && offset ? Array.from(item.title).slice(offset).join("") : item.title,
  }
}
module.exports = { titleScroll }
