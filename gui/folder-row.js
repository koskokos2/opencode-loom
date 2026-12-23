const ui = require("@opencode/ui")
const { summary } = require("./activity")
const { folderDetails } = require("./folder-details")
const { createHold } = require("./hold")
const { hoverMark } = require("./hover-mark")
const { spacing, nameLine, folderHeight, rowAt } = require("./row-layout")

/** @param {WindowContext} ctx @param {TreeData} data
 * @param {{git:import("./review-checkout").Git,reader:ReturnType<typeof import("./pr-reader").installReader>,
 * titles:ReturnType<typeof import("./title-scroll").titleScroll>,folders:ReturnType<typeof import("./folders").createFolders>,
 * canAsk:(source:"popup"|"sidebar")=>boolean,draft:(group:Folder,dialog:boolean,ask?:boolean)=>void,
 * compare:(item:Collision)=>void,menu:(group:Folder,dialog:boolean,event?:UiEvent)=>Promise<void>}} deps */
function createFolderRow(ctx, data, deps) {
  const { git, reader, titles, folders, canAsk, draft, compare, menu } = deps
  const hold = createHold(ctx)
  const optionKey = ctx.services.App.Platform === "macos" ? "⌥" : "Alt"

  /** @param {Folder} group @param {boolean} dialog @param {boolean} overlay @param {boolean} selected */
  function addSession(group, dialog, overlay, selected) {
    const key = (dialog ? "loom-popup-add-" : "loom-add-") + group.path
    const ask = canAsk(dialog ? "popup" : "sidebar")
    return ui.box(
      {
        key,
        role: "button",
        focusable: true,
        w: 14,
        h: 14,
        center: true,
        revealOnHover: true,
        ...hoverMark.props,
        label: "New session in " + group.name,
        help: "New session" + (ask ? `\nHold or ${optionKey}-click to choose a model alias` : ""),
        onDrag: ask ? hold.drag(key, () => draft(group, dialog, true)) : undefined,
        onPress: (e) => {
          if (!hold.swallow(key)) draft(group, dialog, e.alt)
        },
      },
      [
        hoverMark.cover(overlay, dialog, selected),
        ...hoverMark.mark(2),
        ui.icon("plus", { size: 14, color: "icon-base", hoverGroupColor: "icon-strong" }),
      ],
    )
  }

  /** @param {Collision} warning @param {string} path @param {boolean} dialog */
  function overlap(warning, path, dialog) {
    return ui.box(
      {
        key: (dialog ? "loom-popup-overlap-" : "loom-overlap-") + path,
        label: data.agents.title(warning),
        role: "button",
        focusable: true,
        w: 20,
        h: 18,
        center: true,
        ...hoverMark.props,
        help: data.agents.title(warning),
        onPress: () => compare(warning),
      },
      [...hoverMark.mark(), ui.text("⚠︎", { size: 14, color: "status-warning" })],
    )
  }

  /** @param {TreeRow[]} rows @param {number} i @param {boolean} dialog @param {Set<string>} unread @param {boolean} matched
   * @param {string|undefined} active @param {ReturnType<typeof import("./tree-scroll").treeScroll>} scroll */
  return function folderRow(rows, i, dialog, unread, matched, active, scroll) {
    const row = rows[i]
    const { group, open: expanded } = row
    const warning = data.agents.conflicts().find((c) => c.directory === group.path)
    const key = (dialog ? "loom-popup-" : "loom-") + row.key
    const details = folderDetails(data, group.path, git, dialog, reader, titles, key)
    const state = data.git.get(group.path)
    const branch = (data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))) || ""
    const size = data.prefs.folderSize.Get().px
    const line = nameLine(data)
    // A collapsed folder stands in for the open session it hides.
    const selected = matched || (!expanded && group.items.some((item) => item.id === active))
    /** @param {UiEvent} e */
    function locate(e) {
      if (e.x === undefined || e.y === undefined || e.x < 0) return
      const at = rowAt(data, rows, i, e.y)
      return at !== undefined && scroll.shows(at) ? rows[at] : undefined
    }
    return ui.col({ w: "full", pt: spacing(rows, i) }, [
      ui.frame(
        {
          direction: "row",
          align: "center",
          w: "full",
          h: folderHeight(data, group.path),
          opacity: folders.drag.active(group.path, dialog) ? 0.5 : undefined,
          radius: dialog ? 8 : 0,
          hoverGroup: true,
          hover: "surface-hover",
          selected,
          key,
          // Both lines share one sweep, paced by the longer of them.
          onHover: (e) =>
            titles.reveal(key, !!e.entered, branch.length > group.name.length ? branch : group.name, row.member),
          role: "button",
          label: group.name,
          focusable: true,
          onPress: () => folders.expand(group),
          onContextMenu: (e) => void menu(group, dialog, e),
        },
        [
          // The row outside keeps the keyboard and the menu. A press handler here would add a second Tab stop.
          ui.row(
            {
              w: "full",
              h: "full",
              px: 8,
              align: "center",
              cursor: folders.drag.active(group.path, dialog) ? "grabbing" : undefined,
              onDrag: folders.drag.handler(group.path, dialog, locate, () => folders.expand(group)),
            },
            [
              ui.col({ grow: 1, minW: 0, gap: 2 }, [
                // On this line only, so it stays clear of the PR card below.
                ui.row({ align: "center", gap: 6, w: "full", help: titles.help(group.path) }, [
                  folders.icon(group, !!expanded),
                  titles.label(
                    key,
                    group.name,
                    { size, mr: warning ? 0 : titles.margin(key), color: "text-strong", weight: "semibold" },
                    line,
                  ),
                  ...(warning ? [overlap(warning, group.path, dialog)] : []),
                  addSession(group, dialog, !!titles.margin(key), selected),
                  ...(expanded ? [] : summary(group, unread)),
                ]),
                ...(details.length ? [ui.row({ pl: 20, w: "full", align: "center", gap: 4 }, details)] : []),
              ]),
            ],
          ),
          ...folders.drag.hint(row, dialog),
        ],
      ),
    ])
  }
}
module.exports = { createFolderRow }
