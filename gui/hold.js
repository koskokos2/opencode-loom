const HOLD_SECONDS = 0.45
const SLOP = 4

// Holding the pointer down runs `onHold`. The release that ends the hold still
// presses the button, so `swallow` tells the press handler to skip that one.
/** @param {WindowContext} ctx */
function createHold(ctx) {
  /** @type {TaskHandle|undefined} */
  let timer
  let held = ""
  function cancel() {
    timer?.cancel()
    timer = undefined
  }
  ctx.Disposing.Connect(cancel)
  return {
    /** @param {string} key @param {()=>void} onHold @returns {(event:UiEvent)=>void} */
    drag: (key, onHold) => (event) => {
      if (event.phase === "down") {
        held = ""
        cancel()
        timer = task.delay(HOLD_SECONDS, () => {
          timer = undefined
          held = key
          onHold()
        })
      } else if (event.phase === "up" || Math.hypot(event.dx || 0, event.dy || 0) > SLOP) cancel()
    },
    /** @param {string} key */
    swallow(key) {
      cancel()
      const was = held === key
      held = ""
      return was
    },
  }
}
module.exports = { createHold }
