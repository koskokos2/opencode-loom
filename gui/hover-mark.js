const ui = require("@opencode/ui")

/** Outlines a small button under the pointer. Its row is already tinted then, so the usual hover fill hardly shows.
 * Spread `props` into the button and put `mark()` first among its children.
 * @type {{hoverGroup:true,press:"surface-press",radius:number}} */
const props = { hoverGroup: true, press: "surface-press", radius: 4 }

/** @param {number} [outset] How far it reaches past the button, for one no larger than its icon. */
function mark(outset = 0) {
  const pin = { left: -outset, right: -outset, top: -outset, bottom: -outset }
  return [
    ui.box({ pin, radius: 4, fill: "text-base", opacity: 0.14, revealOnHover: true }, []),
    ui.box({ pin, radius: 4, border: "text-base", opacity: 0.35, revealOnHover: true }, []),
  ]
}

/** Hides a name that runs under a button until its row makes room, painted in the hovered row's own layers so it blends
 * in. These are boxes rather than the button's fill, which would fade out. The box around them stays when they go: a
 * missing sibling would have Rune animate the outline from whatever took its place.
 * @param {boolean} shown @param {boolean} dialog @param {boolean} selected */
function cover(shown, dialog, selected) {
  const pin = { left: 0, right: 0, top: 0, bottom: 0 }
  return ui.box(
    { pin },
    shown
      ? [
          ui.box({ pin, fill: dialog ? "surface-1" : "bg-weak" }, []),
          ...(selected ? [ui.box({ pin, fill: "surface-selected" }, [])] : []),
          ui.box({ pin, fill: "surface-hover" }, []),
        ]
      : [],
  )
}
module.exports = { hoverMark: { props, mark, cover } }
