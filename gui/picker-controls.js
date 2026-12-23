const { stateLine } = require("./panel-state")
const ui = require("@opencode/ui")
const { hoverMark } = require("./hover-mark")

/** @param {string} id @param {string} label @param {number} count @param {boolean} active @param {()=>void} onPress */
function pickerTab(id, label, count, active, onPress) {
  return ui.row(
    {
      key: id === "all" ? "loom-all" : "loom-popup-" + id,
      label: count ? `${label} · ${count}` : label,
      role: "tab",
      selected: active,
      focusable: true,
      h: 28,
      px: 8,
      gap: 6,
      radius: 6,
      align: "center",
      hoverGroup: true,
      hover: "surface-hover",
      onPress,
    },
    [
      ui.text(label, { size: 13, color: active ? "text-strong" : "text-muted", hoverGroupColor: "text-strong" }),
      ...(count
        ? [
            ui.box(
              {
                key: "loom-inbox-count",
                h: 16,
                minW: 16,
                px: 5,
                radius: 8,
                center: true,
                fill: active ? "surface-4" : "surface-3",
              },
              [ui.text(String(count), { size: 11, color: "text-base" })],
            ),
          ]
        : []),
    ],
  )
}

const HISTORY = "Search history instead of titles"

/** @param {boolean} messages @param {()=>void} onPress */
function historyButton(messages, onPress) {
  const label = messages ? "Search session titles" : HISTORY
  return ui.iconButton({
    key: "loom-history-toggle",
    label,
    help: label + " · ⌥↵",
    icon: messages ? "magnifying-glass" : "opencode-worktree-sidebar:loom-text-search",
    size: "small",
    variant: "ghost-muted",
    onPress,
  })
}

/** The sidebar's own, outlined on hover like the other buttons there. @param {()=>void} onPress */
function sidebarHistoryButton(onPress) {
  return ui.frame(
    {
      key: "loom-search-history",
      role: "button",
      focusable: true,
      label: HISTORY,
      help: HISTORY + " · ⌥↵",
      direction: "row",
      w: 22,
      h: 22,
      align: "center",
      justify: "center",
      ...hoverMark.props,
      onPress,
    },
    [
      ...hoverMark.mark(),
      ui.icon("opencode-worktree-sidebar:loom-text-search", {
        size: 16,
        color: "icon-base",
        hoverGroupColor: "icon-strong",
      }),
    ],
  )
}

/** @param {string} tab @param {()=>void} hide @param {boolean} canAsk */
function pickerFooter(tab, hide, canAsk) {
  const alias = tab === "new" && canAsk
  const compact = tab === "prs" || alias
  /** @param {string[]} keys @param {string} label */
  function hint(keys, label) {
    return ui.row({ align: "center", gap: compact ? 3 : 5, shrink: false }, [
      ...keys.map((key) => ui.keybind({ keys: key })),
      ui.text(label, { size: 11, color: "text-muted" }),
    ])
  }
  return ui.row({ key: "loom-shortcuts", w: "full", align: "center", px: 8, pt: 7, gap: 8 }, [
    ui.box({ pin: { top: 0, left: -6, right: -6 }, h: 1, fill: "border-weak" }, []),
    ui.row({ grow: 1, minW: 0, align: "center", gap: compact ? 6 : 14, wrap: true }, [
      hint(["Tab"], "switch tab"),
      ...(tab === "prs" ? [hint(["ArrowLeft", "ArrowRight"], "switch PR list")] : []),
      hint(["ArrowUp", "ArrowDown"], "move"),
      hint(["Enter"], "open"),
      ...(alias ? [hint(["alt+Enter"], "choose alias")] : []),
      hint(["mod+."], "actions"),
    ]),
    ui.box(
      {
        key: "loom-hide-hints",
        label: "Hide",
        role: "button",
        focusable: true,
        h: 24,
        px: 4,
        center: true,
        hoverGroup: true,
        onPress: hide,
      },
      [ui.text("Hide", { size: 11, color: "text-muted", hoverGroupColor: "text-strong" })],
    ),
  ])
}

/** @param {string} key @param {string} label @param {boolean} selected @param {()=>void} onPress
 * @param {{count?:number,project?:boolean,inbox?:boolean,help?:string}} [options] */
function choiceChip(key, label, selected, onPress, options = {}) {
  const { count, project, inbox, help } = options
  return ui.row(
    {
      key,
      label: count === undefined ? label : `${label} · ${count}`,
      help,
      role: "button",
      focusable: true,
      selected,
      h: 22,
      gap: 5,
      px: project ? 9 : inbox ? 8 : 6,
      radius: project ? 11 : inbox ? 6 : 5,
      align: "center",
      shrink: false,
      fill: !selected && project ? "surface-1" : undefined,
      hover: "surface-hover",
      hoverGroup: true,
      onPress,
    },
    [
      ui.text(label, {
        size: 12,
        maxW: project ? 182 : undefined,
        truncate: true,
        color: selected ? "text-strong" : "text-muted",
        hoverGroupColor: "text-strong",
      }),
      ...(count === undefined ? [] : [ui.text(String(count), { size: 11, mt: 2, tabular: true, color: "text-weak" })]),
    ],
  )
}

/** @param {ReturnType<typeof import("./scroll-fades").scrollFades>} viewport
 * @param {string} message @param {boolean} [busy] @param {UiNode[]} [actions] */
function emptyResults(viewport, message, busy = false, actions = []) {
  return viewport.frame(
    {
      key: "loom-empty-results",
      w: "full",
      grow: 1,
      minH: 0,
      scrollY: true,
      align: "center",
      pt: 48,
      px: 24,
      pb: 24,
      gap: 10,
    },
    [stateLine(message, busy, "loom-empty-spinner", "loom-empty-label"), ...actions],
  )
}
/** @param {WindowContext} ctx @param {string} prefix */
function copyLogin(ctx, prefix) {
  return ui.button({
    key: prefix + "copy-login",
    text: "Copy “gh auth login”",
    size: "small",
    icon: "copy",
    onPress: () => ctx.services.System.CopyText("gh auth login"),
  })
}
module.exports = { pickerTab, historyButton, sidebarHistoryButton, pickerFooter, choiceChip, emptyResults, copyLogin }
