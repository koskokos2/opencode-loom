const ui = require("@opencode/ui")

/** @param {TreeData} data @param {string} path */
function folderDetails(data, path) {
  const state = data.git.get(path)
  const pr = data.prs.get(path)
  const branch = data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))
  const details = []
  if (branch) {
    details.push(
      ui.icon("branch", { size: 13, color: "icon-base" }),
      ui.text(branch, { size: 12, color: "text-muted", grow: 1, truncate: true, minW: 0 }),
    )
  }
  if (state && data.prefs.counts.Get().shown) {
    /** @type {[string,number | undefined][]} */
    const counts = [
      ["↓", state.behind],
      ["↑", state.ahead],
      ["✱ ", state.changes],
    ]
    for (const [symbol, count] of counts) {
      if (count) details.push(ui.text(`${symbol}${count}`, { size: 11.5, color: "text-weak" }))
    }
  }
  if (pr)
    details.push(
      ui.text("#" + pr.number, {
        size: 12,
        color:
          pr.checks === "FAILURE" || pr.checks === "ERROR"
            ? "status-danger"
            : pr.state === "merged"
              ? "text-weak"
              : "text-strong",
        help: `${pr.repo} · ${pr.state} · ${pr.title}`,
      }),
    )
  return details
}
module.exports = { folderDetails }
