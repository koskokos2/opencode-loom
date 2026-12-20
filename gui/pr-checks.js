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
  const items = pr.checkItems
  if (!items.length) return [{ id: "empty", render: () => [ui.text("No checks reported.", { size: 13 })] }]
  const pending = pendingRuns(pr)
  const passed = items.filter((c) => c.status === "pass").length
  const mixed = passed > 0 && passed < items.length
  const controls = () => [
    ...(pr.state === "OPEN" && items.some((c) => c.status === "fail") ? actions.agent(pr, "ci", "ci") : []),
    ...reviews.checks(pr),
  ]
  /** @type {import("./pr-scroll").Row[]} */
  const rows = []
  if (
    pr.state === "OPEN" &&
    (items.some((c) => c.status === "fail") ||
      (pr.merge?.canMerge && items.some((c) => c.runId && !pending.has(c.runId))))
  )
    rows.push({ id: "reruns", render: () => [ui.row({ gap: 4, wrap: true, w: "full", align: "center" }, controls())] })
  items.forEach((c, i) => {
    if (mixed && !state.passed && c.status === "pass") return
    const url = c.url
    const id = String(c.jobId || i)
    rows.push({
      id: `check:${c.jobId || c.name}:${i}`,
      render: () => [
        ui.row({ w: "full", gap: 6, px: 6, minH: 24, align: "center" }, [
          c.status === "pending"
            ? ui.loader({ size: 14 })
            : ui.icon(c.status === "pass" ? "circle-check" : c.status === "fail" ? "circle-x" : "circle-ban-sign", {
                size: 14,
                color: c.status === "pass" ? "status-success" : c.status === "fail" ? "status-danger" : "text-muted",
              }),
          ui.text(c.name, {
            key: "loom-check-name-" + id,
            size: 13,
            grow: 1,
            minW: 0,
            truncate: true,
            help: `${c.name} · ${c.status}`,
          }),
          ...(c.duration === undefined
            ? []
            : [ui.text(duration(c.duration), { size: 12, tabular: true, color: "text-muted" })]),
          ...(c.jobId && retryable(c, pending) ? reviews.checks(pr, c.jobId) : []),
          ...(url && logLink(url)
            ? [
                ui.button({
                  key: "loom-check-logs-" + id,
                  text: "Logs ↗",
                  size: "small",
                  variant: "ghost-muted",
                  onPress: () => ctx.services.System.OpenExternal(url),
                }),
              ]
            : []),
        ]),
      ],
    })
  })
  if (mixed)
    rows.push({
      id: "passed",
      render: () => [
        ui.row({ w: "full" }, [
          ui.button({
            key: "loom-passed-checks",
            text: `${state.passed ? "Hide" : "Show"} ${passed} passed ${passed === 1 ? "check" : "checks"}`,
            icon: state.passed ? "chevron-down" : "chevron-right",
            size: "small",
            variant: "ghost-muted",
            onPress: () => {
              state.passed = !state.passed
              change()
            },
          }),
        ]),
      ],
    })
  return rows
}
module.exports = { checkRows, pendingRuns, retryable, logLink, duration }
