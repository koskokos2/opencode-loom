/** @typedef {import("./pr-history").Detail} Detail */
/** @typedef {Detail["checkItems"][number]} Check */

// A completed job can belong to a workflow that is still running.
/** @param {Detail} pr */
function pendingRuns(pr) {
  return new Set(pr.checkItems.flatMap((c) => (c.runId && c.status === "pending" ? [c.runId] : [])))
}
/** @param {Check} check @param {Set<number>} pending */
function retryable(check, pending) {
  return (check.status === "fail" || check.status === "cancelled") && (!check.runId || !pending.has(check.runId))
}
/** @param {string|undefined} url */
function logLink(url) {
  return (
    !!url &&
    url.length <= 2048 &&
    /^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]+(?:[/?#][^\s\\]*)?$/i.test(url) &&
    !Array.from(url).some((c) => c.charCodeAt(0) < 32)
  )
}
const { formatDuration: duration } = require("./generated/reader-text")
/** @param {WindowContext} ctx @param {Detail} pr @param {{passed:boolean}} state @param {()=>void} change
 * @param {ReturnType<typeof import("./pr-comments").commentActions>} actions
 * @param {ReturnType<typeof import("./pr-decisions").decisions>} reviews
 * @returns {import("./pr-scroll").Row[]} */
function checkRows(ctx, pr, state, change, actions, reviews) {
  const ui = require("@opencode/ui")
  const { emptyText, notLoadedRows, plural, rule, t, toolbar } = require("./pr-parts")
  const items = pr.checkItems
  const partial = notLoadedRows(pr, "checks")
  if (!items.length && !partial.length) return [{ id: "empty", render: () => [emptyText(t("pr.noChecks"))] }]
  const pending = pendingRuns(pr)
  const passed = items.filter((c) => c.status === "pass").length
  const mixed = passed > 0 && passed < items.length
  /** @type {import("./pr-scroll").Row[]} */
  const rows = [...partial]
  if (
    pr.state === "OPEN" &&
    (items.some((c) => c.status === "fail") ||
      (pr.merge?.canMerge && items.some((c) => c.runId && !pending.has(c.runId))))
  )
    rows.push({
      id: "reruns",
      render: () => [
        toolbar([
          ...(items.some((c) => c.status === "fail") ? actions.agent(pr, "ci", "ci", "ghost") : []),
          ...reviews.checks(pr),
        ]),
      ],
    })
  let shown = 0
  items.forEach((c, i) => {
    if (mixed && !state.passed && c.status === "pass") return
    const url = c.url
    const id = String(c.jobId || i)
    const first = shown++ === 0
    rows.push({
      id: `check:${c.jobId || c.name}:${i}`,
      render: () => [
        ui.row(
          { w: "full", gap: 8, pl: 16, pr: 14, pt: first ? 7 : 8, pb: 7, align: "center", hover: "surface-hover" },
          [
            ...(first ? [] : [rule("top", "#8080800f")]),
            ui.box({ w: 16, h: 16, center: true, shrink: false }, [
              c.status === "pending"
                ? ui.tooltip({}, [ui.loader({ size: 12 }), ui.text("Checks running", { size: 12 })])
                : ui.icon(c.status === "pass" ? "circle-check" : c.status === "fail" ? "circle-x" : "circle-ban-sign", {
                    size: 16,
                    color:
                      c.status === "pass" ? "status-success" : c.status === "fail" ? "status-danger" : "text-muted",
                  }),
            ]),
            ui.text(c.name, {
              key: "loom-check-name-" + id,
              size: 12,
              grow: 1,
              minW: 0,
              truncate: true,
              help: c.name,
            }),
            ...(c.duration === undefined
              ? []
              : [ui.text(duration(c.duration), { size: 11, tabular: true, opacity: 0.55, shrink: false })]),
            ...(c.jobId && retryable(c, pending) ? reviews.checks(pr, c.jobId) : []),
            ...(url && logLink(url)
              ? [
                  ui.frame(
                    {
                      key: "loom-check-logs-" + id,
                      role: "button",
                      focusable: true,
                      label: "Logs ↗",
                      hoverGroup: true,
                      justify: "center",
                      shrink: false,
                      onPress: () => ctx.services.System.OpenExternal(url),
                    },
                    [ui.text(`${t("pr.logs")} ↗`, { size: 11.5, color: "text-muted", hoverGroupColor: "text-base" })],
                  ),
                ]
              : []),
          ],
        ),
      ],
    })
  })
  if (mixed) {
    const label = plural(state.passed ? "pr.hidePassedChecks" : "pr.showPassedChecks", passed)
    rows.push({
      id: "passed",
      render: () => [
        ui.row(
          {
            key: "loom-passed-checks",
            role: "button",
            focusable: true,
            label,
            w: "full",
            gap: 6,
            pl: 16,
            pr: 14,
            pt: 8,
            pb: 7,
            align: "center",
            hoverGroup: true,
            onPress: () => {
              state.passed = !state.passed
              change()
            },
          },
          [
            rule("top", "#80808012"),
            ui.icon(state.passed ? "chevron-down" : "chevron-right", {
              size: 16,
              color: "text-muted",
              hoverGroupColor: "text-base",
            }),
            ui.text(label, { size: 11.5, color: "text-muted", hoverGroupColor: "text-base" }),
          ],
        ),
      ],
    })
  }
  return rows
}
module.exports = { checkRows, pendingRuns, retryable, logLink, duration }
