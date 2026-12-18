const ui = require("@opencode/ui")
const { facts, dot } = require("./pr-dashboard-model")

/** @param {BranchPr} pr @param {string} unread */
function prMark(pr, unread) {
  const color = dot(pr, unread)
  const help = [`${pr.repo} #${pr.number}`, pr.title, ...facts(pr, false, unread)].join(" · ")
  return ui.row({ align: "center", gap: 2, help }, [
    ui.icon("branch", { size: 14, color: pr.state === "open" ? "icon-base" : "icon-weak" }),
    ...(color ? [ui.box({ fill: color, w: 6, h: 6, radius: 3 }, [])] : []),
  ])
}
module.exports = { prMark }
