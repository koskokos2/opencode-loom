const { savedValue } = require("./stores")
/** @param {WindowContext} ctx */
function titleScroll(ctx) {
  const ui = require("@opencode/ui")
  const enabled = savedValue(ctx.services.Store, "marquee", { enabled: true })
  const changed = ctx.CreateSignal()
  let id = "",
    offset = 0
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
    if (!focused) stop()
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
    version: () => changed.Version(),
    title: (/** @type {Item} */ item) =>
      id === item.id && offset ? Array.from(item.title).slice(offset).join("") : item.title,
  }
}
module.exports = { titleScroll }
