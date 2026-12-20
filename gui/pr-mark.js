const ui = require("@opencode/ui")
const { facts, dot, valid } = require("./pr-dashboard-model")

/** @param {BranchPr} pr @param {string} unread @param {number} [size] */
function prMark(pr, unread, size = 14) {
  const color = dot(pr, unread)
  const help = [`${pr.repo} #${pr.number}`, pr.title, ...facts(pr, false, unread)].join(" · ")
  return ui.box({ w: size, h: size, help }, [
    stateIcon(pr.state, size),
    ...(color ? [ui.box({ pin: { right: -2, bottom: -2 }, fill: color, w: 5, h: 5, radius: 3 }, [])] : []),
  ])
}
/** @param {BranchPr["state"]|"closed"} state @param {number} [size] */
function stateIcon(state, size = 14) {
  const suffix = state === "merged" || state === "closed" ? "-" + state : ""
  return ui.icon("opencode-worktree-sidebar:loom-pr" + suffix, {
    size,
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
/** @param {WindowContext} ctx @param {(pr:BranchPr)=>void} open @param {(pr:BranchPr)=>void} github */
function createMarkMenu(ctx, open, github) {
  const { Menu, System } = ctx.services
  /** @param {BranchPr} pr @param {UiEvent} event */
  return async function markMenu(pr, event) {
    if (!valid(pr)) return
    const choice = await Menu.OpenAsync({
      x: event.x,
      y: event.y,
      items: [
        { id: "open-pr", title: `Open PR #${pr.number}`, icon: "review" },
        { id: "github", title: "Open on GitHub", icon: "github" },
        { id: "copy-pr", title: "Copy PR link", icon: "copy" },
        { id: "copy-branch", title: "Copy branch name", icon: "branch" },
      ],
    })
    if (choice === "open-pr") open(pr)
    if (choice === "github") github(pr)
    if (choice === "copy-pr") System.CopyText(pr.url)
    if (choice === "copy-branch") System.CopyText(pr.branch)
  }
}
module.exports = { prMark, stateIcon, createMarkMenu }
