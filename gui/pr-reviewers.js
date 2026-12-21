const { reviewerMark, reviewerNotes, reviewerStatus } = require("./generated/reviewer-card")
const { githubLink } = require("./pr-markdown")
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
    profile: r,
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
/** @param {Detail} pr @param {GitState|undefined} git */
function checkoutNote(pr, git) {
  if (!git?.head || !pr.headSha || pr.state !== "OPEN" || git.head === pr.headSha) return ""
  if (!git.branch) return "Local folder: detached HEAD"
  if (git.branch !== pr.localBranch && git.branch !== pr.branch) return `Local branch: ${git.branch}`
  if (git.behind) return `Local branch is ${git.behind} ${git.behind === 1 ? "commit" : "commits"} behind its upstream`
  return `Local HEAD ${git.head.slice(0, 8)} differs from this PR`
}
/** @param {WindowContext} ctx @param {Detail} pr @param {string} prefix @param {{expanded:boolean}} state @param {()=>void} update @param {GitState|undefined} git @param {boolean} wide */
function reviewerRows(ctx, pr, prefix, state, update, git, wide) {
  const ui = require("@opencode/ui")
  const { avatar } = require("./pr-author")
  const issues = blockers(pr)
  const note = checkoutNote(pr, git)
  const result =
    issues.length || note
      ? [
          ui.row({ w: "full", pl: 30, gap: 8, align: "center", wrap: true }, [
            ...(issues.length
              ? [
                  ui.text(issues.join(" · "), {
                    key: prefix + "blockers",
                    size: 12,
                    color: "status-warning",
                    wrap: true,
                    minW: 0,
                  }),
                ]
              : []),
            ...(note
              ? [ui.text(note, { size: 12, minW: 0, wrap: true, color: "text-muted", key: prefix + "checkout" })]
              : []),
          ]),
        ]
      : []
  if (!pr.reviewers.length) return result
  const { rows, counts } = summary(pr.reviewers)
  /** @type {Map<ReturnType<typeof reviewerMark>|"uncounted",number>} */
  const groups = new Map()
  for (const row of rows) {
    const key = row.uncounted ? "uncounted" : row.mark
    groups.set(key, (groups.get(key) || 0) + 1)
  }
  const marks = /** @type {const} */ ({
    approved: "check",
    changes: "close",
    pending: "clock",
    commented: "comment",
    dismissed: "minus",
    uncounted: "circle-ban-sign",
    "code-owner": "lock",
  })
  if (!wide)
    result.push(
      ui.row({ w: "full", pl: 30, align: "center", gap: 6 }, [
        ui.tooltip({ key: prefix + "reviewer-summary", side: "bottom", align: "start", disabled: state.expanded }, [
          ui.row(
            {
              key: prefix + "reviewers",
              label: `Reviewers · ${rows.length}`,
              role: "button",
              focusable: true,
              selected: state.expanded,
              gap: 8,
              px: 7,
              h: 22,
              radius: 11,
              align: "center",
              hover: "surface-hover",
              border: "border-weak",
              onPress: () => {
                state.expanded = !state.expanded
                update()
              },
            },
            [
              ...Array.from(groups, ([mark, count]) =>
                ui.row({ align: "center", gap: 3 }, [
                  ui.icon(marks[mark], {
                    size: 12,
                    color: mark === "approved" ? "status-success" : mark === "changes" ? "status-danger" : "text-muted",
                  }),
                  ui.text(count, { size: 11.5, color: "text-muted", tabular: true }),
                ]),
              ),
              ui.icon(state.expanded ? "chevron-down" : "chevron-right", { size: 12, color: "text-muted" }),
            ],
          ),
          ui.col({ w: 242, gap: 5 }, [
            ui.text(counts.join(" · "), { size: 12, weight: "semibold", wrap: true, w: "full" }),
            ...rows
              .slice(0, 6)
              .map((r) =>
                ui.row({ w: "full", gap: 6, align: "center" }, [
                  avatar(r.profile.login, r.profile.avatarUrl),
                  ui.text(`${r.label} · ${r.status}`, { size: 12, wrap: true, grow: 1, minW: 0 }),
                ]),
              ),
            ...(rows.length > 6
              ? [ui.text(`Show all ${rows.length} reviewers`, { size: 12, color: "text-muted" })]
              : []),
          ]),
        ]),
      ]),
    )
  const people = []
  if (wide || state.expanded)
    for (const [i, row] of rows.entries()) {
      const url = row.profile.url
      const link = url && githubLink(url)
      const label = `${row.label} · ${[row.status, ...row.notes].join(" · ")}`
      people.push(
        ui.tooltip({ key: prefix + "reviewer-info-" + i, side: "bottom", align: "start" }, [
          ui.row(
            {
              key: prefix + "reviewer-" + i,
              label,
              w: wide ? undefined : "full",
              pl: wide ? 4 : 30,
              pr: 6,
              py: 2,
              align: "center",
              gap: 5,
              ...(link
                ? {
                    role: /** @type {const} */ ("button"),
                    focusable: true,
                    hover: /** @type {const} */ ("surface-hover"),
                    onPress: () => ctx.services.System.OpenExternal(url),
                  }
                : {}),
            },
            [
              ...(wide ? [] : [avatar(row.profile.login, row.profile.avatarUrl)]),
              ...(wide || row.mark === "code-owner"
                ? [
                    ui.icon(marks[row.uncounted ? "uncounted" : row.mark], {
                      size: 13,
                      color:
                        row.mark === "approved"
                          ? "status-success"
                          : row.mark === "changes"
                            ? "status-danger"
                            : "text-muted",
                    }),
                  ]
                : []),
              ui.text(wide ? row.profile.login : label, {
                size: wide ? 12 : 13,
                grow: wide ? undefined : 1,
                minW: 0,
                wrap: true,
              }),
              ...(link && !wide ? [ui.icon("arrow-up-right", { size: 12, color: "icon-weak" })] : []),
            ],
          ),
          ui.col({ w: 236, gap: 6 }, [
            ui.row({ w: "full", gap: 8, align: "center" }, [
              avatar(row.profile.login, row.profile.avatarUrl, 32),
              ui.text(row.profile.name || row.label, { weight: "semibold", size: 13, grow: 1, minW: 0, wrap: true }),
            ]),
            ...[row.status, ...row.notes].map((line) => ui.text(line, { w: "full", size: 12, wrap: true })),
            ...(link ? [ui.text("Open on GitHub ↗", { size: 12, color: "text-muted" })] : []),
          ]),
        ]),
      )
    }
  if (wide) result.push(ui.row({ w: "full", pl: 26, wrap: true, gap: 4, align: "center" }, people))
  else result.push(...people)
  return result
}
module.exports = { reviewerRows, summary, blockers, checkoutNote }
