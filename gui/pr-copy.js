const ui = require("@opencode/ui")

/** @type {WeakMap<WindowContext,{key:string,changed:ReturnType<WindowContext["CreateSignal"]>,timer?:TaskHandle}>} */
const states = new WeakMap()
/** @param {WindowContext} ctx */
function copied(ctx) {
  let state = states.get(ctx)
  if (!state) {
    state = { key: "", changed: ctx.CreateSignal() }
    states.set(ctx, state)
  }
  return state
}

// After a copy, the icon turns into a green check for a moment instead of
// showing a toast. At rest it sits at 45% so it reads as secondary. The small
// form fits inside a line of text and brightens only on its own hover.
/**
 * @param {WindowContext} ctx @param {string} key @param {string} what @param {string} value @param {string} [done]
 * @param {boolean} [small]
 */
function copyControl(ctx, key, what, value, done = "Copied", small = false) {
  const size = small ? 13 : 16
  const state = copied(ctx)
  state.changed.Version()
  const label = "Copy " + what
  const shown = state.key === key
  return ui.box(
    {
      key,
      role: "button",
      label,
      help: shown ? done : label,
      focusable: true,
      center: true,
      w: small ? 18 : 24,
      h: small ? 18 : 24,
      radius: small ? 4 : 5,
      hover: "surface-hover",
      hoverGroup: small || undefined,
      onPress: () => {
        ctx.services.System.CopyText(value)
        state.timer?.cancel()
        state.key = key
        state.changed.Fire()
        state.timer = task.delay(1.5, () => {
          state.key = ""
          state.changed.Fire()
        })
      },
    },
    [
      shown
        ? ui.icon("check", { size, color: "status-success" })
        : ui.icon("copy", { size, color: "text-faint", hoverGroupColor: "text-base" }),
    ],
  )
}
module.exports = { copyControl, copied }
