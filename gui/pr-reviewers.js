const { reviewerMark, reviewerNotes, reviewerStatus } = require("./generated/reviewer-card")
/** @type {Record<string,string>} */
const labels = require("./generated/reviewer-text")
/** @typedef {import("../src/rpc/github-types").PrReviewer} Reviewer */
/** @typedef {import("./pr-history").Detail} Detail */
/** @param {import("./generated/reviewer-card").CardLine} line */
function text({ key, count, vars }) {
  const id = count === undefined ? key : key + (count === 1 ? ".one" : ".other")
  return labels[id].replace(/\{\{(\w+)\}\}/g, (_, /** @type {string} */ field) =>
    String(field === "count" ? count : vars?.[field] || ""),
  )
}
/** @param {Reviewer} r */
function details(r) {
  const notes = reviewerNotes(r).map(text)
  if (r.dismissed) {
    const previous = r.dismissed.previous
    const label =
      previous === "approved" ? "dismissedApproval" : previous === "changes" ? "dismissedChanges" : "dismissed"
    if (previous || r.state !== "dismissed") notes.push(labels["pr.reviewer." + label])
  }
  if (r.codeOwnerFor?.length)
    notes.push(text({ key: "pr.reviewer.codeOwnerFor", vars: { teams: r.codeOwnerFor.join(", ") } }))
  return {
    label: (r.team ? "" : "@") + r.login,
    status: text(reviewerStatus(r)),
    notes,
    mark: reviewerMark(r),
    uncounted: r.uncounted,
  }
}
/** @param {Reviewer[]} reviewers */
function summary(reviewers) {
  const order = ["changes", "code-owner", "pending", "commented", "dismissed", "approved"]
  const rows = reviewers.map(details).sort((a, b) => order.indexOf(a.mark) - order.indexOf(b.mark))
  const counts = order.flatMap((kind) => {
    const n = rows.filter((r) => r.mark === kind && !r.uncounted).length
    if (!n) return []
    return [
      n +
        " " +
        (kind === "code-owner"
          ? n === 1
            ? "code owner"
            : "code owners"
          : labels["pr.reviewer." + kind].toLowerCase()),
    ]
  })
  const excluded = rows.filter((r) => r.uncounted).length
  if (excluded) counts.push(`${excluded} with no write access`)
  return { rows, counts }
}
/** @param {Detail} pr */
function blockers(pr) {
  if (pr.state !== "OPEN") return []
  const issues = []
  if (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") issues.push("Merge conflicts")
  if (pr.review === "CHANGES_REQUESTED") issues.push("Changes requested")
  if (pr.review === "REVIEW_REQUIRED") issues.push("Review required")
  if (pr.checks === "FAILURE" || pr.checks === "ERROR" || pr.checkItems.some((c) => c.status === "fail"))
    issues.push("Checks failed")
  if (pr.mergeState === "BEHIND" || pr.behindBy)
    issues.push(
      pr.behindBy
        ? `${pr.behindBy} ${pr.behindBy === 1 ? "commit" : "commits"} behind ${pr.base}`
        : `Behind ${pr.base}`,
    )
  if (pr.mergeState === "BLOCKED" && !issues.length && !pr.draft) issues.push("Merge blocked on GitHub")
  return issues
}
/** @param {Detail} pr @param {string} prefix @param {{expanded:boolean}} state @param {()=>void} update */
function reviewerRows(pr, prefix, state, update) {
  const ui = require("@opencode/ui")
  const issues = blockers(pr)
  const result = issues.length
    ? [
        ui.text(issues.join(" · "), {
          key: prefix + "blockers",
          size: 13,
          color: "status-warning",
          wrap: true,
          w: "full",
        }),
      ]
    : []
  if (!pr.reviewers.length) return result
  const { rows, counts } = summary(pr.reviewers)
  result.push(
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.button({
        key: prefix + "reviewers",
        text: `Reviewers · ${rows.length}`,
        pressed: state.expanded,
        size: "small",
        variant: state.expanded ? "neutral" : "ghost-muted",
        onPress: () => {
          state.expanded = !state.expanded
          update()
        },
      }),
      ...(rows.some((r) => r.mark === "code-owner") ? [ui.icon("lock", { size: 13, color: "icon-base" })] : []),
      ui.text(counts.join(" · "), { size: 12, color: "text-muted", grow: 1, minW: 0, wrap: true }),
    ]),
  )
  if (state.expanded)
    for (const row of rows) {
      result.push(
        ui.row({ w: "full", align: "center", gap: 5 }, [
          ...(row.mark === "code-owner" ? [ui.icon("lock", { size: 13 })] : []),
          ui.text(`${row.label} · ${[row.status, ...row.notes].join(" · ")}`, {
            size: 13,
            grow: 1,
            minW: 0,
            wrap: true,
          }),
        ]),
      )
    }
  return result
}
module.exports = { reviewerRows, summary, blockers }
