const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./pr-history").Detail} Detail */
/**
 * @typedef {{
 *   title:string, action:string, context:string, direct?:boolean, inline?:string,
 *   draft?:{key:string,initial:string,optional?:boolean}, danger?:boolean,
 *   options?:(update:()=>void)=>UiNode[], actionTools?:(update:()=>void)=>UiNode[],
 *   anyRevision?:boolean, asShown?:boolean, follow?:(pr:Detail)=>Intent|undefined, applied?:()=>void, success?:string, quiet?:boolean, note?:string|UiRichSegment[], placeholder?:string, busy?:string, tone?:"merge",
 *   alternative?:Intent, write:(body:string,latest:Detail,active:()=>boolean)=>Promise<GithubWrite>
 * }} Intent
 * `anyRevision` marks writes to the discussion or the PR itself, which a push, a moving base or a merge doesn't affect.
 * `asShown` skips reading the PR again: GitHub itself refuses the write if the PR has moved from the commit it names.
 * `follow` rebuilds an open form's intent for the PR now on screen. `applied` updates what's on screen after a success.
 * `note` replaces the dialog's revision line and context; `quiet` skips the success toast.
 */

// One action at a time per PR. Capture the session and reviewed revision
// before starting the action. Switching away cancels pending preparation.
/** @param {Rpc} rpc @param {()=>string|undefined} routed */
function reviewWrites(rpc, routed) {
  const pending = new Set()
  /** @param {Intent} intent @param {string} body @param {Detail} pr @param {()=>boolean} active @param {string} session */
  async function finish(intent, body, pr, active, session) {
    const saved = await intent.write(body, pr, () => active() && session === routed())
    if (!saved.ok) throw new Error(saved.output || "GitHub declined the change.")
    if (saved.output) intent.success = saved.output
    return true
  }
  /** @param {Detail} pr @param {string} session @param {Intent} intent @param {string} body @param {()=>boolean} active */
  async function submit(pr, session, intent, body, active) {
    const key = prKey(pr)
    if (pending.has(key)) throw new Error("A review action is already running.")
    if (intent.draft && !intent.draft.optional && !body.trim()) throw new Error("Enter a comment first.")
    pending.add(key)
    try {
      if (!active() || session !== routed()) return false
      if (intent.asShown) return await finish(intent, body, pr, active, session)
      const result = await rpc("githubPullRequest", { repo: pr.repo, number: pr.number })
      if (!active() || session !== routed()) return false
      if (result.status !== "ok" || !result.pr) throw new Error(result.message || "Could not verify the pull request.")
      const latest = result.pr
      if (
        !pr.viewer ||
        pr.viewer !== latest.viewer ||
        pr.id !== latest.id ||
        prKey(latest) !== key ||
        // New commits in the base don't change what was reviewed.
        (!intent.anyRevision &&
          (latest.headSha !== pr.headSha ||
            latest.branch !== pr.branch ||
            latest.base !== pr.base ||
            latest.state !== pr.state))
      )
        throw new Error("The pull request or GitHub account changed. Refresh before continuing.")
      return await finish(intent, body, latest, active, session)
    } finally {
      pending.delete(key)
    }
  }
  return { submit }
}
module.exports = { reviewWrites }
