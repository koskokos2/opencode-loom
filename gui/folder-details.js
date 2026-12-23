const ui = require("@opencode/ui")
const { branchPr, baseLabel } = require("./branch-pr")
const { hoverMark } = require("./hover-mark")

const STALE_BASE = 50

/** Whether a folder has a second line, for its branch, counts or PR. @param {TreeData} data @param {string} path */
function hasDetails(data, path) {
  const state = data.git.get(path)
  const branch = data.prefs.branch.Get().shown
  const counts = data.prefs.counts.Get().shown
  if (!branch && !counts) return false
  if (data.prs.has(path) || (branch && (state?.branch || state?.head))) return true
  return counts && !!(state?.behind || state?.ahead || state?.changes || state?.baseBehind)
}

/** @param {TreeData} data @param {string} path @param {ReturnType<typeof import("./git-actions").installGit>} git @param {boolean} dialog
 * @param {ReturnType<typeof import("./pr-reader").installReader>} reader @param {ReturnType<typeof import("./title-scroll").titleScroll>} titles @param {string} row */
function folderDetails(data, path, git, dialog, reader, titles, row) {
  const state = data.git.get(path)
  const showCounts = data.prefs.counts.Get().shown
  if (!hasDetails(data, path)) return []
  const pr = data.prs.get(path)
  const branch = data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))
  const details = []
  if (branch) {
    details.push(titles.label(row, branch, { size: 11, color: "text-muted", help: titles.help(branch) }, 15))
  } else {
    details.push(ui.box({ grow: 1 }, []))
  }
  if (state && showCounts) {
    const { behind, ahead, changes, baseBehind } = state
    const base = baseLabel(state)
    /** @type {[string,number | undefined,"pull"|"push"|"merge"|"changes",string][]} */
    const counts = [
      ["arrow-up", behind, "pull", `${behind} to pull (as of the last fetch) · Pull`],
      ["arrow-up", ahead, "push", `${ahead} to push · Push`],
      // With a PR, its card says how far behind the base the branch is.
      ["", pr ? 0 : baseBehind, "merge", `${baseBehind} behind ${base} as of the last fetch · Merge ${base}`],
      [
        "opencode-worktree-sidebar:loom-changes",
        changes,
        "changes",
        `${changes} changed ${changes === 1 ? "file" : "files"} · Changes`,
      ],
    ]
    for (const [symbol, count, action, label] of counts) {
      if (!count) continue
      const merge = action === "merge"
      const icon = merge
        ? ui.box({ w: 5, h: 5, radius: 3, fill: count >= STALE_BASE ? "status-warning" : "icon-base" }, [])
        : ui.icon(symbol, { size: 12, mr: -1, color: "icon-base", hoverGroupColor: "icon-strong" })
      const control = ui.frame(
        {
          key: (dialog ? "loom-popup-" : "loom-") + action + "-" + path,
          role: "button",
          direction: "row",
          align: "center",
          h: 15,
          label,
          help: label,
          focusable: true,
          ...hoverMark.props,
          px: merge ? 0 : 4,
          // The merge dot takes the slot of the PR icon, which it never shows beside.
          ...(merge ? { w: 16, ml: -2, justify: "center" } : { ml: -2, mr: -2 }),
          onPress: (e) => {
            if (action === "changes") return void data.changes.working(path)
            void git.request(merge && (e.alt || e.shift) ? "rebase" : action, path)
          },
        },
        [
          ...hoverMark.mark(),
          action === "pull" ? ui.box({ rotate: 180 }, [icon]) : icon,
          ...(merge
            ? []
            : [
                ui.text(String(count), {
                  size: 11,
                  tabular: true,
                  color: "text-muted",
                  hoverGroupColor: "text-strong",
                }),
              ]),
        ],
      )
      if (merge) details.unshift(control)
      else details.push(control)
    }
  }
  if (pr)
    details.unshift(
      branchPr(data, reader, pr, {
        key: (dialog ? "loom-popup-" : "loom-") + "branch-pr-" + path,
        path,
        size: 12,
        props: { gap: 3, px: 2, ml: -2, h: 15, radius: 4 },
      }),
    )
  return details
}
module.exports = { folderDetails, hasDetails }
