const { prKey } = require("./generated/pr-queue")

/** @typedef {import("./git-actions").Run} Run */
/** @typedef {import("./review-checkout").Detail} Detail */
/** @typedef {{pr:Detail,directory:string,state:GitState,action:string,output:string,message?:string,backup?:string,command?:string,details?:{label:string,text:string}[],unconfirmed?:boolean}} Failure */

const LOST = "Lost contact with the Loom server. Check the checkout before retrying."

/** @type {WeakMap<Error,Run>} */
const runs = new WeakMap()
/** The Git step that failed, with what an agent needs to fix it. @param {unknown} error */
const failedRun = (error) => (error instanceof Error ? runs.get(error) : undefined)

/** Why Loom didn't start a checkout. @param {RpcResults["githubReviewCheckout"]} result @param {Detail} pr */
function stopped(result, pr) {
  if (result.reason === "worktree") return `Branch already open in ${result.worktree}`
  if (result.reason === "dirty") return "This folder has uncommitted changes."
  if (result.reason === "mismatch")
    return `This folder's origin is ${result.output || "not on GitHub"}, not ${pr.repo}.`
}

/** @param {WindowContext} ctx @param {Pick<import("./review-checkout").Git,"failures"|"fix"|"show">} git */
function reviewFailures(ctx, git) {
  const { System, Toast } = ctx.services
  /** @param {Failure} failure */
  function record({ pr, directory, state, action, output, message, backup, command, details = [], unconfirmed }) {
    const at = System.Now()
    const { repo, number, title, url, branch, base, headSha } = pr
    /** @type {Run} */
    const run = {
      plan: { directory, action: "review" },
      title: `Check out PR #${number}`,
      runID: System.RandomId(),
      at,
      state,
      output,
      done: { ok: false, output, ...(backup ? { stashBackup: backup } : {}) },
      ...(unconfirmed ? { unconfirmed } : {}),
      report: {
        action,
        source: "Loom's Review PR",
        directory,
        at,
        output,
        pr: { repo, number, title, url, branch, base, headSha },
        ...(command ? { command } : {}),
        details,
      },
    }
    git.failures.set(JSON.stringify([directory, "review"]), run)
    if (git.failures.size > 20) git.failures.delete(git.failures.keys().next().value || "")
    const error = new Error(message || output || "Could not check out this pull request.")
    runs.set(error, run)
    return error
  }
  /** @param {Detail} pr */
  function resolved(pr) {
    for (const [key, { plan, report }] of git.failures)
      if (plan.action === "review" && report?.pr && prKey(report.pr) === prKey(pr)) git.failures.delete(key)
  }
  /** @param {unknown} error @param {number} number */
  function notify(error, number) {
    const message = error instanceof Error ? error.message : "Could not start the review. Check the Loom server."
    const run = failedRun(error)
    if (!run) return Toast.Error(message)
    Toast.Show({
      variant: "error",
      title: `Couldn't check out #${number}`,
      description: message.slice(0, 220),
      persistent: true,
      actions: [
        { label: "Fix in new session", run: () => git.fix(run) },
        { label: "Show output", variant: "secondary", run: () => git.show(run) },
      ],
    })
  }
  return { record, resolved, notify }
}
module.exports = { failedRun, reviewFailures, stopped, LOST }
