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
const marks = /** @type {const} */ ({
  approved: "check",
  changes: "close",
  pending: "clock",
  commented: "comment",
  dismissed: "minus",
  "code-owner": "lock",
})
/** @type {Record<string,number>} */
const markOpacity = { pending: 0.55, commented: 0.55, dismissed: 0.55, "code-owner": 0.75 }
/** @param {string} mark */
const markColor = (mark) =>
  mark === "approved" ? "status-success" : mark === "changes" ? "status-danger" : "text-muted"
/** @param {ReturnType<typeof details>} row @param {number} [size] */
function glyph(row, size = 11) {
  const ui = require("@opencode/ui")
  const opacity = row.uncounted ? 0.45 : markOpacity[row.mark]
  // 2.5 marks a dismissed review with an open circle; Rune has no such icon.
  if (row.mark === "dismissed")
    return ui.box({ w: size, h: size, center: true, shrink: false, opacity }, [
      ui.box({ w: size - 4, h: size - 4, radius: size, border: "text-muted" }, []),
    ])
  return ui.icon(marks[row.mark], {
    size,
    color: markColor(row.mark),
    // A reviewer whose review doesn't count keeps their mark, faded.
    opacity,
  })
}

// Wide panels list each reviewer after the status, as a glyph and a name
// with a card on hover. Narrow panels show counts by status that open a
// menu, whoever holds the PR up first.
/** @param {WindowContext} ctx @param {Detail} pr @param {string} prefix @param {boolean} wide */
function reviewerItems(ctx, pr, prefix, wide) {
  const ui = require("@opencode/ui")
  const { avatar } = require("./pr-author")
  if (!pr.reviewers.length) return []
  const { rows, counts } = summary(pr.reviewers)
  if (!wide) {
    /** @type {Map<keyof typeof marks,number>} */
    const groups = new Map()
    for (const row of rows) groups.set(row.mark, (groups.get(row.mark) || 0) + 1)
    const key = prefix + "reviewers"
    const open = async () => {
      const picked = await ctx.services.Menu.OpenAsync({
        anchorKey: key,
        label: "Reviewers",
        minWidth: 280,
        items: rows.map((row, i) => ({
          id: "reviewer-" + i,
          title: row.profile.login,
          icon: marks[row.mark],
          detail: row.status,
          enabled: !!(row.profile.url && githubLink(row.profile.url)),
        })),
      })
      const row = picked ? rows[Number(picked.slice("reviewer-".length))] : undefined
      if (row?.profile.url && githubLink(row.profile.url)) ctx.services.System.OpenExternal(row.profile.url)
    }
    return [
      ui.row(
        {
          key,
          label: `Reviewers: ${counts.join(", ")}`,
          help: counts.join(", "),
          role: "button",
          focusable: true,
          gap: 8,
          px: 7,
          h: 20,
          radius: 10,
          align: "center",
          shrink: false,
          hover: "surface-hover",
          border: "border-base",
          onPress: () => void open(),
        },
        Array.from(groups, ([mark, count]) =>
          ui.row({ align: "center", gap: 3 }, [
            ui.icon(marks[mark], { size: 11, color: markColor(mark), opacity: markOpacity[mark] }),
            ui.text(count, { size: 11, color: "text-muted", tabular: true }),
          ]),
        ),
      ),
    ]
  }
  return rows.map((row, i) => {
    const url = row.profile.url
    const link = url && githubLink(url)
    const handle = row.profile.team ? row.profile.slug : row.profile.name ? "@" + row.profile.login : ""
    return ui.tooltip({ key: prefix + "reviewer-info-" + i, side: "bottom", align: "start" }, [
      ui.row(
        {
          key: prefix + "reviewer-" + i,
          label: `${row.label} · ${[row.status, ...row.notes].join(" · ")}`,
          align: "center",
          gap: 3,
          shrink: false,
          ...(link
            ? {
                role: /** @type {const} */ ("button"),
                focusable: true,
                onPress: () => ctx.services.System.OpenExternal(url),
              }
            : {}),
        },
        [glyph(row), ui.text(row.profile.login, { size: 11, color: "text-muted", noWrap: true })],
      ),
      ui.col({ minW: 160, maxW: 260, gap: 6 }, [
        ui.row({ gap: 8, align: "center" }, [
          avatar(row.profile.login, row.profile.avatarUrl, 32),
          ui.col({ minW: 0, shrink: true }, [
            ui.text(row.profile.name || row.profile.login, { weight: "semibold", size: 13, wrap: true }),
            ...(handle ? [ui.text(handle, { size: 11, mono: true, opacity: 0.65 })] : []),
          ]),
        ]),
        ...(row.mark === "dismissed"
          ? []
          : [
              ui.row({ gap: 6, align: "center" }, [
                glyph(row, 12),
                ui.text(row.status, { size: 12, wrap: true, shrink: true }),
              ]),
            ]),
        ...row.notes.map((line) => ui.text(line, { w: "full", size: 12, wrap: true })),
        ...(link ? [ui.text(labels["pr.reviewer.open"], { size: 11, opacity: 0.6 })] : []),
      ]),
    ])
  })
}
module.exports = { reviewerItems, summary }
