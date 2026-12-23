const ui = require("@opencode/ui")
const { hoverMark } = require("./hover-mark")
const { idleCounts } = require("./model")
const { family } = require("./session-family")

const anchor = "loom-filter-options"
const title = "Filter sessions and folders"
// The 2.5 menu had a 224-point content box, four points of padding and a one-point border.
const width = 234

/** @param {WindowContext} ctx @param {TreeData} data @param {()=>void} actions */
function installSidebarFilter(ctx, data, actions) {
  const { Popover, Sessions } = ctx.services
  const { filters } = data.prefs
  ctx.AddPopover({
    id: "sidebar-filter",
    title,
    width,
    render(view) {
      const state = data.prefs.sidebar()
      const { ignore } = state
      const counts = idleCounts(data.groups(), data.git, {
        ...data.prefs.options(),
        ...state,
        current: family(Sessions, Sessions.Routed()?.id).at(-1),
        unread: data.unread(),
        prs: data.prs,
        restored: data.restored,
      })
      /** @param {string} id @param {string} label @param {boolean} checked @param {()=>void} onPress @param {number} [count] */
      function row(id, label, checked, onPress, count) {
        return ui.row(
          {
            key: "loom-filter-" + id,
            w: "full",
            h: 28,
            px: 6,
            gap: 8,
            align: "center",
            radius: 5,
            role: "checkbox",
            label: `${label}${count ? ", " + count : ""}, ${checked ? "checked" : "unchecked"}`,
            hover: "surface-hover",
            focusable: true,
            onPress,
          },
          [
            ui.text(label, { size: 12.5, grow: 1, minW: 0, noWrap: true }),
            ...(count
              ? [ui.text(String(count), { key: "loom-count-" + id, size: 11, mt: 2, tabular: true, opacity: 0.5 })]
              : []),
            ui.box(
              {
                w: 16,
                h: 16,
                radius: 3.5,
                center: true,
                border: checked ? undefined : view.dark ? "#ffffff33" : "#00000033",
                fill: checked ? "#3b6fd1" : view.dark ? "#ffffff17" : "#00000017",
              },
              checked ? [ui.icon("opencode-worktree-sidebar:loom-filter-check", { size: 12, color: "#ffffff" })] : [],
            ),
          ],
        )
      }
      /** @param {string} text */
      const hint = (text) =>
        ui.col({ w: "full", px: 6, pb: 6 }, [
          ui.text(text, { wrap: true, w: "full", size: 11.5, lineHeight: 16, color: "text-muted" }),
        ])
      const active = filters.filtered()
      const days = filters.days()
      return ui.frame(
        {
          key: "loom-sidebar-filter",
          label: title,
          role: "group",
          focusGroup: true,
          w: width,
          pad: 4,
          gap: 1,
          radius: 8,
          border: "border-base",
          fill: "surface-1",
          shadow: "floating",
        },
        [
          ui.row({ w: "full", h: active ? 23 : 20, px: 6, pb: 2, align: "center", justify: "between" }, [
            ui.text("FILTER", { size: 10.5, tracking: 0.525, weight: "semibold", color: "text-muted" }),
            ...(active
              ? [
                  ui.box(
                    {
                      key: "loom-filter-reset",
                      role: "button",
                      label: "Reset filters",
                      px: 5,
                      h: 20,
                      radius: 4,
                      center: true,
                      hover: "surface-hover",
                      focusable: true,
                      onPress: filters.reset,
                    },
                    [ui.text("Reset", { size: 11, weight: "medium", color: view.dark ? "#6ea8fe" : "#285cb8" })],
                  ),
                ]
              : []),
          ]),
          row("idle", "Hide idle sessions", state.hideIdle, filters.toggleIdle, counts.sessions),
          hint("Not open, pinned, waiting, failed, running or unread"),
          ui.row(
            { w: "full", gap: 3, px: 6, pt: 2, pb: 8, label: "Idle after" },
            Object.entries(filters.ages).map(([value, description]) => {
              const age = Number(value)
              const text = !age ? "Now" : age === 30 ? "1m" : age % 7 ? age + "d" : age / 7 + "w"
              const help = age ? `Idle after ${description} without activity` : "Idle as soon as it's read"
              const selected = age === days
              return ui.box(
                {
                  key: "loom-filter-age-" + age,
                  role: "radio",
                  selected,
                  label: help,
                  help,
                  helpSide: "top",
                  minW: 20,
                  h: 20,
                  px: 3,
                  center: true,
                  radius: 4,
                  focusable: true,
                  hover: selected ? undefined : "surface-hover",
                  onPress: () => filters.after(age),
                },
                [
                  ...(selected
                    ? [ui.box({ pin: { top: 0, left: 0, bottom: 0, right: 0 }, radius: 4, fill: "#3b6fd138" }, [])]
                    : []),
                  ui.text(text, { size: 11, tabular: true, color: selected ? "text-strong" : "text-muted" }),
                ],
              )
            }),
          ),
          ui.box({ mx: 2, h: 1, mb: 4, fill: "border-base" }, []),
          row("folders", "Hide idle folders", state.hideEmpty, filters.toggleFolders, counts.folders),
          hint(
            `Ungrouped, with no shown sessions${ignore.changes ? "" : ", changes"}${ignore.ahead ? "" : ", commits to push"} or open PR`,
          ),
          row("changes", "Ignore uncommitted changes", ignore.changes, () => filters.toggleIgnore("changes")),
          row("ahead", "Ignore commits to push", ignore.ahead, () => filters.toggleIgnore("ahead")),
        ],
      )
    },
  })
  return () =>
    ui.frame(
      {
        key: anchor,
        role: "button",
        focusable: true,
        direction: "row",
        w: 22,
        h: 22,
        align: "center",
        justify: "center",
        ...hoverMark.props,
        label: title,
        help: title + "\nRight-click or press ⌥↵ for sidebar actions",
        keys: ["alt+Enter"],
        onKey: actions,
        onContextMenu: actions,
        // Anchor to the full search row. If end alignment would cross the window
        // edge, Desktop flips to the start of the row, keeping the panel over the tree.
        onPress: () =>
          Popover.Toggle({
            id: "sidebar-filter",
            anchorKey: "loom-sidebar-search",
            triggerKey: anchor,
            align: "end",
            gap: 0,
          }),
      },
      [
        ...hoverMark.mark(),
        ui.icon("opencode-worktree-sidebar:loom-filter", {
          size: 16,
          color: "icon-base",
          hoverGroupColor: "icon-strong",
        }),
        ...(filters.filtered()
          ? [ui.box({ pin: { top: 4, right: 4 }, w: 5, h: 5, radius: 3, fill: "#4c6ef5" }, [])]
          : []),
      ],
    )
}

module.exports = { installSidebarFilter }
