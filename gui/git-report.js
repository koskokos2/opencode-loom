const { labels } = require("./git-model")
/** @typedef {import("./git-actions").Run} Run */

/** What an agent asked to recover the run gets. @param {Run} run @returns {import("../src/git-recovery").FailureReport} */
function runReport({ title, plan, at, state, output, done, report }) {
  const details = [
    ...(report?.details ?? []),
    ...(done?.stashBackup ? [{ label: "Backup", text: done.stashBackup }] : []),
  ]
  return {
    action: title,
    source: "Loom's " + labels[plan.action],
    ...report,
    directory: plan.directory,
    at,
    state,
    output,
    ...(details.length ? { details } : {}),
  }
}
module.exports = { runReport }
