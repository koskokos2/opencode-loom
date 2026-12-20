const ui = require("@opencode/ui")
const { facts, dot } = require("./pr-dashboard-model")

/** @param {BranchPr} pr @param {string} unread */
function prMark(pr, unread) {
  const color = dot(pr, unread)
  const help = [`${pr.repo} #${pr.number}`, pr.title, ...facts(pr, false, unread)].join(" · ")
  return ui.box({ w: 14, h: 14, help }, [
    stateIcon(pr.state),
    ...(color ? [ui.box({ pin: { right: -2, bottom: -2 }, fill: color, w: 5, h: 5, radius: 3 }, [])] : []),
  ])
}
/** @param {BranchPr["state"]|"closed"} state */
function stateIcon(state) {
  const suffix = state === "merged" || state === "closed" ? "-" + state : ""
  return ui.icon("opencode-worktree-sidebar:loom-pr" + suffix, {
    size: 14,
    color:
      state === "merged"
        ? "#a371f7"
        : state === "closed"
          ? "status-danger"
          : state === "draft"
            ? "icon-weak"
            : "status-success",
  })
}
module.exports = { prMark, stateIcon }
