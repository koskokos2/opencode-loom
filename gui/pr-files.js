const { savedValue } = require("./stores")
const { scrollFades } = require("./scroll-fades")
/** @param {import("./pr-scroll").Row[]} rows */
function fileIndex(rows) {
  /** @type {Map<string,{path:string,index:number,count:number}>} */
  const files = new Map()
  rows.forEach(({ path }, index) => {
    if (!path) return
    const row = files.get(path)
    if (row) row.count++
    else files.set(path, { path, index, count: 1 })
  })
  return [...files.values()]
}
/** @param {WindowContext} ctx */
function reviewFiles(ctx) {
  const rail = scrollFades(ctx)
  const ui = require("@opencode/ui")
  const saved = savedValue(ctx.services.Store, "prFilesRail", { shown: true })
  /** @param {import("./pr-scroll").Row[]} rows @param {UiNode} list @param {(index:number)=>void} jump */
  return (rows, list, jump) => {
    const files = fileIndex(rows)
    if (files.length < 2) return list
    const shown = saved.Get().shown
    const toggle = ui.button({
      key: "loom-thread-files",
      size: "small",
      text: shown ? "Hide files" : "Show files",
      icon: shown ? "file-tree-active" : "file-tree",
      onPress: () => saved.Set({ shown: !shown }),
    })
    if (!shown) return ui.col({ w: "full", grow: 1, minH: 0, gap: 6 }, [toggle, list])
    return ui.row({ w: "full", grow: 1, minH: 0, gap: 10 }, [
      ui.col({ w: 182, h: "full", gap: 6 }, [
        toggle,
        rail.frame(
          { key: "loom-thread-rail", w: "full", grow: 1, minH: 0, scrollY: true, gap: 4 },
          files.map(({ path, index, count }) =>
            ui.button({
              key: "loom-thread-file-" + index,
              label: `${path}, ${count} threads`,
              help: path,
              text: `${count} · ${path.split("/").pop()}`,
              w: "full",
              size: "small",
              variant: "ghost-muted",
              onPress: () => jump(index),
            }),
          ),
        ),
      ]),
      ui.col({ grow: 1, minW: 0, h: "full" }, [list]),
    ])
  }
}
module.exports = { reviewFiles, fileIndex }
