const { savedValue } = require("./stores")
const { scrollFades } = require("./scroll-fades")
const { badgeOf } = require("./generated/reader-text")
const { rule, t } = require("./pr-parts")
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
// Files that share a name also show their folder.
/** @param {string} path @param {{path:string}[]} files */
function shortName(path, files) {
  const name = path.slice(path.lastIndexOf("/") + 1)
  const shared = files.some((f) => f.path !== path && f.path.slice(f.path.lastIndexOf("/") + 1) === name)
  return shared ? path.split("/").slice(-2).join("/") : name
}
// The files rail sits right of the threads on a wide panel. Its button lives in
// the thread bar, so it stays put while the threads scroll. Without room for the
// rail, or with one file, the button opens the same list in a popover.
/** @param {WindowContext} ctx */
function reviewFiles(ctx) {
  const rail = scrollFades(ctx)
  const ui = require("@opencode/ui")
  const saved = savedValue(ctx.services.Store, "prFilesRail", { shown: true })
  /** @type {{files:ReturnType<typeof fileIndex>,active:string,jump:(path:string)=>void}|undefined} */
  let popup
  // Desktop places the popover but draws no surface, and ignores one on the root element.
  ctx.AddPopover({
    id: "thread-files",
    render: () => {
      if (!popup) return
      const { files, active, jump } = popup
      return ui.col({ w: 240 }, [
        ui.frame(
          {
            key: "loom-files-popup",
            label: t("pr.filesRail"),
            role: "group",
            w: "full",
            maxH: 360,
            scrollY: true,
            pt: 8,
            px: 6,
            pb: 6,
            radius: 8,
            border: "border-base",
            fill: "surface-1",
            shadow: "floating",
          },
          [
            heading(),
            ...fileRows(files, active, (path) => {
              ctx.services.Popover.Close()
              jump(path)
            }),
          ],
        ),
      ])
    },
  })
  const heading = () =>
    ui.text(t("pr.filesRail").toUpperCase(), {
      size: 10.5,
      weight: "semibold",
      tracking: 0.42,
      color: "text-faint",
      px: 8,
      pt: 2,
      pb: 6,
    })
  /** @param {ReturnType<typeof fileIndex>} files @param {string} active @param {(path:string)=>void} jump */
  function fileRows(files, active, jump) {
    return files.map(({ path, index, count }) => {
      const on = path === active
      const badge = badgeOf(path)
      return ui.row(
        {
          key: "loom-thread-file-" + index,
          role: "button",
          focusable: true,
          label: `${path}, ${count} ${count === 1 ? "thread" : "threads"}`,
          help: path,
          w: "full",
          h: 28,
          px: 8,
          gap: 6,
          radius: 5,
          align: "center",
          fill: on ? "#3b6fd11c" : undefined,
          hover: "surface-hover",
          hoverGroup: true,
          onPress: () => jump(path),
        },
        [
          ...(on ? [ui.box({ pin: { left: 0, top: 0, bottom: 0 }, w: 2, fill: "#4f94f4" }, [])] : []),
          ui.text(badge.label, { size: 10, weight: "bold", mono: true, color: badge.color, shrink: false }),
          ui.text(shortName(path, files), {
            size: 12,
            color: on ? "text-base" : "text-muted",
            hoverGroupColor: "text-base",
            grow: 1,
            minW: 0,
            truncate: true,
          }),
          ui.text(String(count), {
            size: 11,
            mt: 2,
            color: on ? "text-base" : "text-muted",
            opacity: 0.55,
            tabular: true,
            shrink: false,
          }),
        ],
      )
    })
  }
  /** @param {import("./pr-scroll").Row[]} rows @param {boolean} wide @param {string} active @param {(path:string)=>void} jump */
  function toggle(rows, wide, active, jump) {
    const files = fileIndex(rows)
    if (!wide || files.length < 2)
      return [
        ui.iconButton({
          key: "loom-thread-files",
          icon: "file-tree",
          label: t("pr.filesRail"),
          help: t("pr.filesRail"),
          disabled: !files.length,
          size: "small",
          variant: "ghost-muted",
          onPress: () => {
            popup = { files, active, jump }
            ctx.services.Popover.Toggle({ id: "thread-files", anchorKey: "loom-thread-files", align: "end", gap: 4 })
          },
        }),
      ]
    const shown = saved.Get().shown
    const label = t(shown ? "pr.hideFilesRail" : "pr.showFilesRail")
    return [
      ui.iconButton({
        key: "loom-thread-files",
        icon: shown ? "file-tree-active" : "file-tree",
        label,
        help: label,
        pressed: shown,
        size: "small",
        variant: "ghost-muted",
        onPress: () => saved.Set({ shown: !shown }),
      }),
    ]
  }
  /** @param {import("./pr-scroll").Row[]} rows @param {UiNode} list @param {boolean} wide @param {string} active @param {(path:string)=>void} jump */
  function wrap(rows, list, wide, active, jump) {
    const files = fileIndex(rows)
    if (!wide || files.length < 2 || !saved.Get().shown) return list
    const current = files.some((f) => f.path === active) ? active : files[0].path
    return ui.row({ w: "full", grow: 1, minH: 0 }, [
      ui.col({ grow: 1, minW: 0, h: "full" }, [list]),
      ui.col({ w: 215, h: "full", shrink: false }, [
        rule("left"),
        rail.frame({ key: "loom-thread-rail", w: "full", grow: 1, minH: 0, scrollY: true, pt: 8, px: 6, pb: 20 }, [
          heading(),
          ...fileRows(files, current, jump),
        ]),
      ]),
    ])
  }
  return { toggle, wrap }
}
module.exports = { reviewFiles, fileIndex }
