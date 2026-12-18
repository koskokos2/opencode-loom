const ui = require("@opencode/ui")

/** @param {TreeData} data @param {string} path @param {ReturnType<typeof import("./git-actions").installGit>} git @param {boolean} dialog */
function folderDetails(data, path, git, dialog) {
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
    /** @type {[string,number | undefined,import("./git-model").GitAction?][]} */
    const counts = [
      ["↓", state.behind, "pull"],
      ["↑", state.ahead, "push"],
      ["↙", state.baseBehind, "merge"],
      ["✱ ", state.changes],
    ]
    for (const [symbol, count, action] of counts) {
      if (!count) continue
      const text = ui.text(`${symbol}${count}`, { size: 11.5, color: "text-weak" })
      if (!action) details.push(text)
      else {
        const label = action === "merge" ? `Merge origin/${state.base}` : action === "pull" ? "Pull" : "Push"
        details.push(
          ui.frame(
            {
              key: (dialog ? "loom-popup-" : "loom-") + action + "-" + path,
              role: "button",
              label,
              help: `${label} · ${path}`,
              focusable: true,
              hover: "surface-hover",
              radius: 4,
              px: 2,
              onPress: (e) => void git.request(action === "merge" && (e.alt || e.shift) ? "rebase" : action, path),
            },
            [text],
          ),
        )
      }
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
