/** @typedef {import("./git-actions").Run} Run */

// The page reports a failure as soon as the host answers it.
const REPLY_MS = 5000
/** A failed write is reported twice: by the host as it fails, and by the page, which knows the files, the message and
 * how to start again. This keeps one notice with what both know.
 * @param {WindowContext} ctx @param {Pick<ReturnType<typeof import("./git-actions").installGit>,"failures"|"fix"|"show">} git
 * @param {ReturnType<typeof import("./recovery").recovery>} fixes */
function pageFailures(ctx, git, fixes) {
  const { Toast, System } = ctx.services
  let settledAt = -Infinity
  /** @param {string} directory */
  const reported = (directory) =>
    [...git.failures.values()]
      .reverse()
      .find((run) => run.notice && run.plan.directory === directory && System.Now() - run.at < REPLY_MS)
  /** @param {string} directory @param {ToastSpec} spec @param {import("../src/git-recovery").FailureReport} [report] */
  function show(directory, spec, report) {
    const settled = System.Now() - settledAt < REPLY_MS
    settledAt = -Infinity
    if (settled) return
    const run = reported(directory)
    if (run?.unconfirmed) return
    const actions = [...(spec.actions ?? [])]
    if (report) actions.unshift({ label: "Fix in new session", run: () => (run ? git.fix(run) : fixes.fix(report)) })
    if (!run) return void Toast.Show({ ...spec, variant: "error", actions })
    if (!actions.length) return
    if (report) run.report = report
    run.notice?.Dismiss()
    run.notice = undefined
    if (actions.length < 3) actions.push({ label: "Show output", variant: "secondary", run: () => git.show(run) })
    Toast.Show({ ...spec, variant: "error", actions })
  }
  return {
    show,
    /** The person cancelled a write or was already told why it was refused, so the page's one report of it is dropped. */
    settle() {
      settledAt = System.Now()
    },
  }
}
module.exports = { pageFailures }
