const ui = require("@opencode/ui")
const { prMark } = require("./pr-mark")

/** @param {TreeData} data @param {string} path @param {ReturnType<typeof import("./git-actions").installGit>} git @param {boolean} dialog @param {ReturnType<typeof import("./pr-reader").installReader>} reader */
function folderDetails(data, path, git, dialog, reader) {
  const state = data.git.get(path)
  const showCounts = data.prefs.counts.Get().shown
  if (!showCounts && !data.prefs.branch.Get().shown) return []
  const pr = data.prs.get(path)
  const branch = data.prefs.branch.Get().shown && (state?.branch || state?.head?.slice(0, 8))
  const details = []
  if (branch) {
    details.push(ui.text(branch, { size: 11, color: "text-muted", grow: 1, truncate: true, minW: 0, help: branch }))
  } else {
    details.push(ui.box({ grow: 1 }, []))
  }
  if (state && showCounts) {
    /** @type {[string,number | undefined,"pull"|"push"|"merge"|"changes",string][]} */
    const counts = [
      ["arrow-up", state.behind, "pull", "Pull"],
      ["arrow-up", state.ahead, "push", "Push"],
      ["", state.baseBehind, "merge", `Merge origin/${state.base}`],
      ["opencode-worktree-sidebar:loom-changes", state.changes, "changes", "Changes"],
    ]
    for (const [symbol, count, action, label] of counts) {
      if (!count) continue
      const base = action === "merge"
      const icon = base
        ? ui.box({ w: 5, h: 5, radius: 3, fill: "icon-base" }, [])
        : ui.icon(symbol, { size: 12, mr: -1, color: "icon-base" })
      const control = ui.frame(
        {
          key: (dialog ? "loom-popup-" : "loom-") + action + "-" + path,
          role: "button",
          direction: "row",
          align: "center",
          h: 15,
          label: `${label} · ${count}`,
          help: `${label} · ${count} · ${path}`,
          focusable: true,
          hover: "surface-hover",
          radius: 4,
          px: base ? 0 : 4,
          ...(base ? {} : { ml: -2, mr: -2 }),
          ...(base ? { w: 14, justify: "center" } : {}),
          onPress: (e) => {
            if (action === "changes") return void data.changes.working(path)
            void git.request(action === "merge" && (e.alt || e.shift) ? "rebase" : action, path)
          },
        },
        [
          action === "pull" ? ui.box({ rotate: 180 }, [icon]) : icon,
          ...(base ? [] : [ui.text(String(count), { size: 11, tabular: true, color: "text-muted" })]),
        ],
      )
      if (base) details.unshift(control)
      else details.push(control)
    }
  }
  if (pr)
    details.unshift(
      ui.frame(
        {
          key: (dialog ? "loom-popup-" : "loom-") + "branch-pr-" + path,
          role: "button",
          focusable: true,
          label: `${pr.repo} #${pr.number} · ${pr.title}`,
          direction: "row",
          align: "center",
          gap: 3,
          px: 2,
          ml: -2,
          h: 15,
          hover: "surface-hover",
          radius: 4,
          onPress: () => reader.open(pr),
          onContextMenu: (e) => void reader.markMenu(pr, e),
        },
        [prMark(pr, reader.comments.label(pr), 12)],
      ),
    )
  return !branch && details.length === 1 ? [] : details
}
module.exports = { folderDetails }
