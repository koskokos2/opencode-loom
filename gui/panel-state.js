const ui = require("@opencode/ui")

/** A centred message, with a spinner before it while something loads. The spinner stands in for the dots after it.
 * @param {string} text @param {boolean} busy @param {string} spinner @param {string} label The keys of its parts. */
function stateLine(text, busy, spinner, label) {
  return ui.row({ gap: 8, align: "center", justify: "center", w: "full" }, [
    ...(busy ? [ui.loader({ key: spinner, size: 10 })] : []),
    ui.text(text, {
      key: label,
      size: 13,
      color: "text-muted",
      wrap: true,
      textAlign: "center",
      minW: 0,
      shrink: true,
    }),
  ])
}
/** What a panel shows instead of its content: that it's loading, has nothing to show, or failed. Every panel puts it in
 * the same place, which the diff page's `.wcp-empty-state` matches, so nothing moves when one replaces another.
 * @param {string} text @param {{key:string,busy?:boolean,actions?:UiNode[],pin?:{top:number,left:number,right:number}}} options */
function panelState(text, { key, busy = false, actions = [], pin }) {
  return ui.col({ key, ...(pin ? { pin } : { w: "full" }), align: "center", gap: 10, px: 20, py: 36, shrink: false }, [
    stateLine(text, busy, key + "-spinner", key + "-text"),
    ...actions,
  ])
}
/** One line above content that's already showing, while more of it loads. `slot` is as wide as the icons of the rows
 * around it, so its spinner and text line up with theirs.
 * @param {string} text @param {{key?:string,busy?:boolean,slot:number,gap:number,px:number,h:number}} options */
function statusLine(text, { key, busy = true, slot, gap, px, h }) {
  return ui.row({ key, w: "full", minH: h, px, gap, align: "center", shrink: false }, [
    ...(busy ? [ui.box({ w: slot, center: true, shrink: false }, [ui.loader({ size: 10 })])] : []),
    ui.text(text, { size: 13, color: "text-muted", wrap: true, maxLines: 3, grow: 1, minW: 0, help: text }),
  ])
}
module.exports = { panelState, stateLine, statusLine }
