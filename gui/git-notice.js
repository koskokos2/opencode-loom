const { failureHeadline } = require("./generated/git-recovery")
const { canStash } = require("./git-model")

/** @typedef {import("./git-actions").Run} Run */
/** @typedef {Record<"show"|"fix"|"backup"|"stash",(run:Run)=>void>} NoticeActions */

/** @param {Run} run @param {Pick<NoticeActions,"show">} actions @returns {ToastSpec} */
function progressNotice(run, { show }) {
  return {
    variant: "loading",
    title: run.title + "…",
    description: run.plan.directory,
    persistent: true,
    actions: [{ label: "Show output", variant: "secondary", run: () => show(run) }],
  }
}
// Success closes by itself. Anything the user may need to act on stays until dismissed.
/** @param {Run} run @param {NoticeActions} actions @returns {ToastSpec} */
function resultNotice(run, { show, fix, backup, stash }) {
  const { done, title, plan } = run
  const output = /** @type {ToastAction} */ ({ label: "Show output", variant: "secondary", run: () => show(run) })
  if (done?.ok)
    return {
      variant: "success",
      title: title + " completed",
      description: plan.directory,
      actions: [done.stashBackup ? { label: "View backup", variant: "secondary", run: () => backup(run) } : output],
    }
  if (run.unconfirmed)
    return {
      variant: "error",
      title: title + " · Result unknown",
      description: `Check ${plan.directory} before retrying.`,
      persistent: true,
      actions: [output],
    }
  return {
    variant: "error",
    title: title + " failed",
    description: [plan.directory.split(/[\\/]/).pop(), failureHeadline(run.output).replace(/:$/, "")]
      .filter(Boolean)
      .join(" · "),
    persistent: true,
    actions: [
      canStash(plan, run.output)
        ? { label: `Stash, ${plan.action} and reapply`, run: () => stash(run) }
        : { label: "Fix in new session", run: () => fix(run) },
      output,
    ],
  }
}
// Each folder has one notice, so a retry replaces the failure it answers.
/** @param {WindowContext["services"]["Toast"]} toast @param {NoticeActions} actions */
function gitNotices(toast, actions) {
  /** @type {Map<string,ToastHandle>} */
  const open = new Map()
  /** @param {string} directory */
  function clear(directory) {
    open.get(directory)?.Dismiss()
    open.delete(directory)
  }
  /** @param {Run} run @param {ToastSpec} spec */
  function replace(run, spec) {
    clear(run.plan.directory)
    open.set(run.plan.directory, toast.Show(spec))
  }
  return {
    clear,
    progress: (/** @type {Run} */ run) => replace(run, progressNotice(run, actions)),
    result: (/** @type {Run} */ run) => replace(run, resultNotice(run, actions)),
  }
}
module.exports = { gitNotices, progressNotice, resultNotice }
