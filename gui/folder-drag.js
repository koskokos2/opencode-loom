const ui = require("@opencode/ui")
const { groupOf } = require("./generated/folder-groups")

const SLOP = 4

// Desktop's own drag item would take the row's press as well, leaving no way to
// fold a folder by clicking it. Here a release that never moved is the click.
/** @param {WindowContext} ctx
 * @param {{groups:()=>FolderGroup[],visible:(path:string)=>boolean,join:(id:string,path:string)=>void,
 * leave:(path:string)=>void,create:(paths:string[])=>void}} deps */
function folderDrag(ctx, { groups, visible, join, leave, create }) {
  const changed = ctx.CreateSignal()
  /** @type {{path:string,dialog:boolean,over?:TreeRow}|undefined} */
  let drag
  // What letting go over the row would do, if anything.
  /** @param {string} path @param {TreeRow|undefined} row @returns {{label:string,run:()=>void}|undefined} */
  function outcome(path, row) {
    if (!row || !visible(path)) return
    const own = groupOf(groups(), path)
    const member = row.collection || (row.open === undefined ? undefined : groupOf(groups(), row.group.path))
    const id = member?.id || row.member
    if (id) return id === own?.id ? undefined : { label: "Add to group", run: () => join(id, path) }
    if (row.open === undefined) return own && { label: "", run: () => leave(path) }
    const target = row.group.path
    if (target !== path && visible(target)) return { label: "Group", run: () => create([target, path]) }
  }
  /** @param {string} path @param {boolean} dialog @param {(event:UiEvent)=>TreeRow|undefined} locate
   * @param {()=>void} click @returns {(event:UiEvent)=>void} */
  function handler(path, dialog, locate, click) {
    return (event) => {
      if (event.phase === "down") drag = undefined
      else if (event.phase === "move") {
        if (!path || (!drag && Math.hypot(event.dx || 0, event.dy || 0) <= SLOP)) return
        const over = locate(event)
        if (drag && drag.over?.key === over?.key) return
        drag = { path, dialog, over }
        changed.Fire()
      } else if (drag) {
        const { over } = drag
        drag = undefined
        changed.Fire()
        if (!event.cancelled) outcome(path, over)?.run()
      } else if (event.phase === "up" && !event.cancelled) click()
    }
  }
  /** @param {TreeRow} row @param {boolean} dialog */
  function hint(row, dialog) {
    if (!drag || drag.dialog !== dialog || drag.over?.key !== row.key) return []
    const label = outcome(drag.path, row)?.label
    if (!label) return []
    return [
      ui.box({ pin: { left: 2, right: 2, top: 2, bottom: 2 }, border: "border-strong", radius: 4 }, [
        ui.box({ pin: { top: 3, right: 6 }, px: 6, py: 1, radius: 4, fill: "surface-4" }, [
          ui.text(label, { size: 11, color: "text-strong" }),
        ]),
      ]),
    ]
  }
  return {
    handler,
    hint,
    /** @param {string} path @param {boolean} dialog */
    active: (path, dialog) => drag?.path === path && drag.dialog === dialog,
    version: () => changed.Version(),
  }
}
module.exports = { folderDrag }
