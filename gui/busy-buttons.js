// Quick work ends before this many seconds, so its button only dims.
const SPIN_AFTER = 0.12

/** Buttons for work that takes a moment. One dims as its work starts. If that isn't over right away, a spinner takes the
 * place of its icon, or joins its words. The words stay the same.
 * @param {()=>void} [redraw] Renders the buttons again. */
function busyButtons(redraw = () => {}) {
  /** The busy buttons, by key, and whether each has its spinner yet. @type {Map<string,{spins:boolean,timer?:TaskHandle}>} */
  const working = new Map()
  /** Whether a button drawn by hand shows its spinner now. Call it on every render, also when the button isn't busy.
   * @param {string} key @param {boolean} busy */
  function spins(key, busy) {
    if (!busy) {
      working.get(key)?.timer?.cancel()
      working.delete(key)
      return false
    }
    const known = working.get(key)
    if (known) return known.spins
    /** @type {{spins:boolean,timer?:TaskHandle}} */
    const item = { spins: false }
    working.set(key, item)
    item.timer = task.delay(SPIN_AFTER, () => {
      item.spins = true
      redraw()
    })
    return false
  }
  /** The same buttons for one thing that several may be on screen of, such as a pull request, whose buttons share keys:
   * an idle one would end the spinner of another's. @param {string} owner */
  const of = (owner) => drawn((key) => owner + "\n" + key)
  /** @param {(key:string)=>string} name */
  const drawn = (name) => ({
    of,
    /** @param {string} key @param {boolean} busy */
    spins: (key, busy) => spins(name(key), busy),
    /** @param {UiButtonProps & {key:string,busy?:boolean}} props */
    button({ busy = false, ...props }) {
      const ui = require("@opencode/ui")
      if (spins(name(props.key), busy)) return ui.button({ ...props, loading: true })
      return ui.button({ ...props, disabled: busy || props.disabled })
    },
    /** @param {UiIconButtonProps & {key:string,busy?:boolean}} props */
    icon({ busy = false, ...props }) {
      const ui = require("@opencode/ui")
      if (!spins(name(props.key), busy)) return ui.iconButton({ ...props, disabled: busy || props.disabled })
      // Desktop's icon button has no loading state. This is as large, so nothing around it moves.
      const { key, label, help, size } = props
      const side = size === "small" ? 24 : 28
      return ui.box({ key, label, help, w: side, h: side, center: true, shrink: false }, [ui.loader({ size: 14 })])
    },
  })
  return drawn((key) => key)
}
/** Reports work that has no button on screen. Work that ends almost at once shows nothing.
 * @param {WindowContext["services"]["Toast"]} toast @param {string} title @param {string} [description]
 * @returns {()=>void} Ends the report. */
function progressToast(toast, title, description) {
  /** @type {ToastHandle|undefined} */
  let shown
  const timer = task.delay(0.3, () => {
    shown = toast.Show({ variant: "loading", title, description, persistent: true })
  })
  return () => {
    timer.cancel()
    shown?.Dismiss()
  }
}
module.exports = { busyButtons, progressToast }
