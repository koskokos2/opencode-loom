const { prKey } = require("./generated/pr-queue")
// The same words as the server's, which go through the same check.
const LOST =
  "GitHub didn't confirm the change. It may have gone through, so check the pull request before trying again."
const LOST_POST =
  "GitHub didn't confirm the comment. It may have been posted, so check the pull request before sending it again."
/** Whether a write's outcome is unknown rather than failed. @param {string|undefined} output */
const unconfirmed = (output) => !!output?.startsWith("GitHub didn't confirm")
/** @type {Set<string>} */
const WRITES = new Set([
  "githubResolveThread",
  "githubEditComment",
  "githubDeleteComment",
  "githubSetCommentTask",
  "githubCommitSuggestion",
  "githubMarkReady",
  "githubUpdateBranch",
  "githubRerunChecks",
  "githubSetPullRequestState",
  "githubApprovePullRequest",
  "githubRequestChanges",
])
const POSTS = new Set(["githubCommentPullRequest", "githubReplyThread"])
/** Those methods all answer with `ok` and `output`.
 * @template {keyof RpcResults} K @param {K} method @param {unknown} answer @returns {answer is RpcResults[K]} */
const answersWrite = (method, answer) => !!answer && (WRITES.has(method) || POSTS.has(method))
/** The RPC with a lost reply to a write answered as unconfirmed, since the server may have sent it. A merge keeps
 * throwing: its tracker follows it. @param {Rpc} rpc @returns {Rpc} */
function confirmed(rpc) {
  /** @template {keyof RpcResults} K @param {K} method @param {RpcInput<K>} input @param {string} [directory] @returns {Promise<RpcResults[K]>} */
  async function send(method, input, directory) {
    try {
      return await rpc(method, input, directory)
    } catch (error) {
      const lost = { ok: false, output: POSTS.has(method) ? LOST_POST : LOST }
      if (answersWrite(method, lost)) return lost
      throw error
    }
  }
  send.metrics = rpc.metrics
  send.lastPrRead = rpc.lastPrRead
  return send
}
/** @typedef {import("./pr-history").Detail} Detail */
/**
 * @typedef {{
 *   title:string, action:string, context:string, direct?:boolean, inline?:string, target?:string,
 *   draft?:{key:string,initial:string,optional?:boolean}, danger?:boolean,
 *   options?:(update:()=>void)=>UiNode[], actionTools?:(update:()=>void)=>UiNode[],
 *   opened?:()=>void, confirmed?:()=>void, applied?:(shown:Detail,body:string)=>void,
 *   anyRevision?:boolean, quickCheck?:boolean, follow?:(pr:Detail)=>Intent|undefined, success?:string, quiet?:boolean, note?:string|UiRichSegment[], placeholder?:string, tone?:"merge",
 *   alternative?:Intent, write:(body:string,latest:Detail)=>Promise<GithubWrite>
 * }} Intent
 * `target` names what the action changes, such as one thread: a second action on it waits for the first to finish.
 * `anyRevision` marks writes to the discussion or the PR itself, which a push, a moving base or a merge doesn't affect.
 * `quickCheck` checks the PR with the faster summary read, so `write` gets the PR as it was shown.
 * `follow` rebuilds an open form's intent for the PR now on screen. `applied` updates the PR on screen after a success.
 * `opened` fills the dialog's own fields as it opens. `confirmed` keeps their values before the write waits its turn.
 * `note` replaces the dialog's revision line and context; `quiet` skips the success toast.
 */

// Actions on a PR run one after another, in the order they were clicked. Each is sent even if the reader switches tab
// or session meanwhile: it names the PR, account and revision it was clicked on, and those are checked first.
/** @param {Rpc} rpc */
function reviewWrites(rpc) {
  /** @type {Map<string,Promise<unknown>>} */
  const queue = new Map()
  const running = new WeakSet()
  /** @param {Detail} pr @param {Intent} intent */
  async function current(pr, intent) {
    const ref = { repo: pr.repo, number: pr.number }
    const quick = intent.quickCheck ? (await rpc("githubPullRequestSummary", ref)).pr : undefined
    const result = intent.quickCheck ? undefined : await rpc("githubPullRequest", ref)
    const latest = result?.status === "ok" ? result.pr : quick
    if (!latest) throw new Error(result?.message || "Could not verify the pull request.")
    if (
      !pr.viewer ||
      pr.viewer !== latest.viewer ||
      pr.id !== latest.id ||
      prKey(latest) !== prKey(pr) ||
      // New commits in the base don't change what was reviewed.
      (!intent.anyRevision &&
        (latest.headSha !== pr.headSha ||
          latest.branch !== pr.branch ||
          latest.base !== pr.base ||
          latest.state !== pr.state))
    )
      throw new Error("The pull request or GitHub account changed. Refresh before continuing.")
    return result?.pr ?? pr
  }
  /** @param {Detail} pr @param {Intent} intent @param {string} body */
  async function send(pr, intent, body) {
    const saved = await intent.write(body, await current(pr, intent))
    if (!saved.ok) throw new Error(saved.output || "GitHub declined the change.")
    if (saved.output) intent.success = saved.output
  }
  /** Resolves once GitHub accepted the change, and throws why it didn't.
   * @param {Detail} pr @param {Intent} intent @param {string} body */
  async function submit(pr, intent, body) {
    if (running.has(intent)) throw new Error("A review action is already running.")
    if (intent.draft && !intent.draft.optional && !body.trim()) throw new Error("Enter a comment first.")
    const key = prKey(pr)
    intent.confirmed?.()
    running.add(intent)
    const sent = (queue.get(key) ?? Promise.resolve()).then(() => send(pr, intent, body))
    const settled = sent.catch(() => {})
    queue.set(key, settled)
    try {
      await sent
    } finally {
      running.delete(intent)
      if (queue.get(key) === settled) queue.delete(key)
    }
  }
  return { submit }
}
module.exports = { reviewWrites, confirmed, unconfirmed }
