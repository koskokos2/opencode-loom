const { reviewerMark, reviewerNotes, reviewerStatus } = require("./generated/reviewer-card")
const { relative } = require("./generated/reader-text")
const { githubLink } = require("./pr-markdown")
/** @type {Record<string,string>} */
const labels = require("./generated/reviewer-text")
/** @typedef {import("../src/rpc/github-types").PrReviewer} Reviewer */
/** @typedef {import("./pr-history").Detail} Detail */
/** @param {import("./generated/reviewer-card").CardLine} line @param {number} now @returns {string} */
function text({ key, count, vars, at }, now) {
  const id = count === undefined ? key : key + (count === 1 ? ".one" : ".other")
  const state = labels[id].replace(/\{\{(\w+)\}\}/g, (_, /** @type {string} */ field) =>
    String(field === "count" ? count : vars?.[field] || ""),
  )
  const age = at ? relative(at, now) : ""
  if (!age) return state
  return text({ key: age === "now" ? "pr.reviewer.justNow" : "pr.reviewer.when", vars: { state, age } }, now)
}
/** @typedef {{text:string,mark?:keyof typeof marks}} Note */
/** @param {Reviewer} r @param {number} now */
function details(r, now) {
  /** @type {Note[]} */
  const notes = reviewerNotes(r).map((line) => ({ text: text(line, now) }))
  if (r.dismissed) {
    const { previous, at } = r.dismissed
    const label =
      previous === "approved" ? "dismissedApproval" : previous === "changes" ? "dismissedChanges" : "dismissed"
    notes.push({ text: text({ key: "pr.reviewer." + label, at }, now), mark: previous ?? "dismissed" })
  }
  if (r.codeOwnerFor?.length)
    notes.push({ text: text({ key: "pr.reviewer.codeOwnerFor", vars: { teams: r.codeOwnerFor.join(", ") } }, now) })
  return {
    profile: r,
    label: (r.team ? "" : "@") + r.login,
    status: text(reviewerStatus(r), now),
    notes,
    mark: reviewerMark(r),
    uncounted: r.uncounted,
  }
}
/** Reviewers in GitHub's order, and again with whoever holds the PR up first.
 * @param {Reviewer[]} reviewers @param {number} now */
function summary(reviewers, now) {
  const order = ["changes", "code-owner", "pending", "commented", "dismissed", "approved"]
  const rows = reviewers.map((r) => details(r, now))
  const urgent = [...rows].sort((a, b) => order.indexOf(a.mark) - order.indexOf(b.mark))
  const counts = order.flatMap((kind) => {
    const n = rows.filter((r) => r.mark === kind).length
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
  return { rows, urgent, counts }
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
/** The card's status line shows the review itself, or the lock while a code owner's is outstanding. @param {Reviewer} r */
const cardMark = (r) => (r.codeOwner && r.state === "pending" ? "code-owner" : r.state)
/** @param {{mark:keyof typeof marks,uncounted?:boolean}} row @param {number} [size] */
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
  const { rows, urgent, counts } = summary(pr.reviewers, ctx.services.System.Now())
  if (!wide) {
    /** @type {Map<keyof typeof marks,number>} */
    const groups = new Map()
    for (const row of urgent) groups.set(row.mark, (groups.get(row.mark) || 0) + 1)
    const key = prefix + "reviewers"
    const open = async () => {
      const picked = await ctx.services.Menu.OpenAsync({
        anchorKey: key,
        label: "Reviewers",
        minWidth: 280,
        items: urgent.map((row, i) => ({
          id: "reviewer-" + i,
          title: row.profile.login,
          icon: marks[row.mark],
          detail: row.status,
          enabled: !!(row.profile.url && githubLink(row.profile.url)),
        })),
      })
      const row = picked ? urgent[Number(picked.slice("reviewer-".length))] : undefined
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
          label: `${row.label} · ${[...(row.profile.state === "dismissed" ? [] : [row.status]), ...row.notes.map((note) => note.text)].join(" · ")}`,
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
        // A dismissed review has its own line below, which says what it was.
        ...(row.profile.state === "dismissed"
          ? []
          : [
              ui.row({ gap: 6, align: "center" }, [
                glyph({ ...row, mark: cardMark(row.profile) }, 12),
                ui.text(row.status, { size: 12, wrap: true, shrink: true }),
              ]),
            ]),
        ...row.notes.map((note) =>
          note.mark
            ? ui.row({ gap: 6, align: "center" }, [
                note.mark === "dismissed"
                  ? glyph({ mark: "dismissed" }, 12)
                  : ui.icon(marks[note.mark], { size: 12, color: "text-muted", opacity: 0.55 }),
                ui.text(note.text, { size: 12, wrap: true, shrink: true }),
              ])
            : ui.text(note.text, { w: "full", size: 12, wrap: true }),
        ),
        ...(link ? [ui.text(labels["pr.reviewer.open"], { size: 11, opacity: 0.6 })] : []),
      ]),
    ])
  })
}
module.exports = { reviewerItems, summary }
