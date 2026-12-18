const ui = require("@opencode/ui")
const { prMark } = require("./pr-mark")

/** @param {TreeData} data @param {string} path @param {ReturnType<typeof import("./git-actions").installGit>} git @param {boolean} dialog @param {ReturnType<typeof import("./pr-reader").installReader>} reader */
function folderDetails(data, path, git, dialog, reader) {
  const state = data.git.get(path)
  const pr = data.prs.get(path)
  const branch = data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))
  const details = []
  if (branch) {
    details.push(
      ...(pr ? [] : [ui.icon("branch", { size: 13, color: "icon-base" })]),
      ui.text(branch, { size: 12, color: "text-muted", grow: 1, truncate: true, minW: 0 }),
    )
  }
  if (state && data.prefs.counts.Get().shown) {
    /** @type {[string,number | undefined,"pull"|"push"|"merge"|"changes",string][]} */
    const counts = [
      ["↓", state.behind, "pull", "Pull"],
      ["↑", state.ahead, "push", "Push"],
      ["↙", state.baseBehind, "merge", `Merge origin/${state.base}`],
      ["✱ ", state.changes, "changes", "Changes"],
    ]
    for (const [symbol, count, action, label] of counts) {
      if (!count) continue
      const text = ui.text(`${symbol}${count}`, { size: 11.5, color: "text-weak" })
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
            onPress: (e) => {
              if (action === "changes") return void data.changes.working(path)
              void git.request(action === "merge" && (e.alt || e.shift) ? "rebase" : action, path)
            },
          },
          [text],
        ),
      )
    }
  }
  if (pr)
    details.push(
      ui.frame(
        {
          key: (dialog ? "loom-popup-" : "loom-") + "branch-pr-" + path,
          role: "button",
          focusable: true,
          label: `${pr.repo} #${pr.number} · ${pr.title}`,
          direction: "row",
          align: "center",
          gap: 3,
          hover: "surface-hover",
          radius: 4,
          onPress: () => reader.open(pr),
        },
        [
          prMark(pr, reader.comments.label(pr)),
          ui.text("#" + pr.number, {
            size: 12,
            color: pr.state === "merged" ? "text-weak" : "text-strong",
            help: pr.title,
          }),
        ],
      ),
    )
  return details
}
module.exports = { folderDetails }
