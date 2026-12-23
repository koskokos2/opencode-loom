const ui = require("@opencode/ui")
const { relativeTime } = require("./generated/agent-activity")
const { stateIcon } = require("./pr-mark")

/** @typedef {import("./review-picker").Item} Item */
/** @typedef {import("./pr-dashboard-model").Ref} Ref */

/** The PR search, for the folder it searches. Without one, only a link works.
 * @param {{source:string,editor:Editor,ref?:Ref,items:Item[],cursor:number,revision:number,now:number,list:ReturnType<typeof import("./scroll-fades").scrollFades>,choose:(ref:Ref,preview?:boolean)=>Promise<void>}} state */
function searchView({ source, editor, ref, items, cursor, revision, now, list, choose }) {
  return [
    ...(source ? [ui.text(source, { size: 12, truncate: true, color: "text-muted", help: source })] : []),
    ui.field({
      key: "loom-review-search",
      w: "full",
      editor,
      placeholder: source ? "Search by title, number or GitHub PR link" : "GitHub PR link",
      keys: ["ArrowUp", "ArrowDown", "Enter", "Shift+Enter", "alt+Enter"],
      clearable: true,
    }),
    ...(ref
      ? [
          ui.button({
            key: "loom-review-link",
            text: `${ref.repo} #${ref.number}`,
            onPress: () => void choose(ref),
          }),
        ]
      : []),
    ...(items.length
      ? [
          list.list({
            key: "loom-review-results",
            w: "full",
            grow: 1,
            minH: 0,
            version: `${revision}:${cursor}`,
            scrollToIndex: cursor,
            count: items.length,
            estimatedRowHeight: 57,
            rowKey: (i) => "loom-review-" + items[i].number,
            renderRow: (i) => {
              const pr = items[i]
              return resultRow(pr, i === cursor, now, (e) => void choose(pr, e.shift || e.alt))
            },
          }),
        ]
      : []),
  ]
}
/** @param {()=>void} fix @param {()=>void} show */
function failureActions(fix, show) {
  return ui.row({ w: "full", gap: 6 }, [
    ui.button({ key: "loom-review-fix", text: "Fix in new session", size: "small", onPress: fix }),
    ui.button({ key: "loom-review-output", text: "Show output", size: "small", variant: "ghost", onPress: show }),
  ])
}
/** @param {()=>void} back */
function backButton(back) {
  return ui.iconButton({
    key: "loom-review-back",
    icon: "chevron-left",
    label: "Back",
    variant: "ghost-muted",
    size: "small",
    onPress: back,
  })
}
/** @param {Item} pr @param {boolean} selected @param {number} now @param {(event:UiEvent)=>void} onPress */
function resultRow(pr, selected, now, onPress) {
  return ui.frame(
    {
      w: "full",
      role: "button",
      focusable: true,
      label: pr.title,
      pad: 8,
      gap: 4,
      radius: 6,
      fill: selected ? "surface-selected" : undefined,
      hover: "surface-hover",
      onPress,
    },
    [
      reviewTitle(pr),
      ui.text(
        [pr.draft ? "Draft" : pr.state, pr.author && "@" + pr.author, pr.branch, relativeTime(pr.updated, now)]
          .filter(Boolean)
          .join(" · "),
        { size: 12, truncate: true, color: "text-muted" },
      ),
    ],
  )
}
/** @param {Item} pr */
function reviewTitle(pr) {
  return ui.row({ w: "full", align: "center", gap: 6 }, [
    stateIcon(pr.draft && pr.state === "open" ? "draft" : pr.state),
    ui.text(`#${pr.number} · ${pr.title}`, { size: 13, weight: "medium", grow: 1, minW: 0, truncate: true }),
  ])
}
module.exports = { backButton, failureActions, searchView }
