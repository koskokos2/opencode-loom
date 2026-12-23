const { prKey } = require("./generated/pr-queue")
const { unconfirmed } = require("./pr-write")
/** @typedef {import("./changes-source").Revision} Revision */
/** The files GitHub last gave viewed marks for, at a head commit. The page asks again only when that commit changes.
 * @typedef {{headSha?:string,paths:Set<string>}} Listed */
/** The files of the full diff on screen when that diff ends at `head`. @typedef {(head:string)=>Promise<Set<string>|undefined>} DiffPaths */
// The same words as the server's, which go through the same check.
const LOST_COMMENT =
  "GitHub didn't confirm the comment. It may have been posted, so check the pull request before sending it again."
const LOST_MARK = "GitHub didn't confirm the change. It may have gone through."
/** The comments GitHub is being sent, whichever tab they came from. Leaving a tab doesn't stop one.
 * @type {Set<string>} */
const posting = new Set()
/** The GitHub account each window writes as. Another one is only used once a refusal has named it on screen.
 * @type {WeakMap<WindowContext,string>} */
const accounts = new WeakMap()
/** Refused because another GitHub account is signed in, which the message names. */
class AccountChanged extends Error {}
/** @param {Record<string,unknown>} input */
function postKey({ repo, number, commitId, path, line, side, startLine, startSide, body }) {
  return JSON.stringify([String(repo).toLowerCase(), number, commitId, path, line, side, startLine, startSide, body])
}
/** Whether this same comment was sent and has no answer yet. @param {Record<string,unknown>} input */
const isPosting = (input) => posting.has(postKey(input))
/** Why a pull request couldn't be read. @param {{status:string,message?:string}} result */
function unchecked({ status, message }) {
  if (status === "missing") return "The GitHub CLI (gh) isn't installed."
  if (status === "logged-out") return "The GitHub CLI is signed out."
  return `Loom couldn't check the pull request on GitHub.${message ? ` ${message}` : ""}`
}
/** A write that throws was refused before anything was sent, and the message says why. A write that was sent always
 * answers, also when its reply was lost.
 * @param {Rpc} rpc @param {import("./changes-embed").Binding} binding @param {Revision} pr @param {WindowContext} ctx @param {()=>void} refresh
 * @param {{listed?:Listed,moved?:()=>void}} [options] */
function diffReview(rpc, binding, pr, ctx, refresh, { listed = { paths: new Set() }, moved } = {}) {
  const { Layout, Sessions } = ctx.services
  const ref = { repo: pr.repo, number: pr.number }
  const pending = new Set()
  if (pr.viewer && !accounts.has(ctx)) accounts.set(ctx, pr.viewer)
  if (listed.headSha !== pr.headSha) Object.assign(listed, { headSha: pr.headSha, paths: new Set() })
  let version = 0
  async function readViewed() {
    const token = ++version
    const result = await rpc("githubViewedFiles", ref)
    // The page keeps this answer even if another tab covered it meanwhile, and won't ask again.
    if (result.ok && token === version && listed.headSha === pr.headSha)
      listed.paths = new Set(Object.keys(result.files))
    return result
  }
  /** @param {string} path */
  async function requireMark(path) {
    if (listed.paths.has(path)) return
    const result = await readViewed()
    if (!result.ok) throw Error(`Loom couldn't read which files are viewed. ${result.output}`.trim())
    if (!Object.hasOwn(result.files, path)) throw Error("GitHub doesn't list this file in the pull request.")
  }
  /** @param {string} path @param {DiffPaths} [diffPaths] */
  async function requireShown(path, diffPaths) {
    const paths = await diffPaths?.(pr.headSha || "").catch(() => undefined)
    if (!paths) throw Error("The diff on screen isn't the pull request's latest. Try again once it updates.")
    if (!paths.has(path)) throw Error("This file isn't in the diff on screen.")
  }
  /** @param {unknown} method @param {Record<string,unknown>} input @param {()=>boolean} current @param {DiffPaths} [diffPaths] */
  async function request(method, input, current, diffPaths) {
    const active = () => {
      const session = Sessions.Routed()
      return (
        current() &&
        session?.serverId === "local" &&
        session.id === binding.sessionId &&
        session.directory === binding.directory &&
        Layout.PanelState(binding.tab, binding.sessionId) === "visible"
      )
    }
    const left = "Its tab was left first."
    // Taken now, so a write sent before the person read about another account can't use it.
    const account = accounts.get(ctx)
    if (!pr.viewer || !pr.id || !pr.headSha) throw Error("Loom couldn't verify the pull request and your account.")
    if (!active()) throw Error(left)
    if (method === "githubViewedFiles") {
      if (
        typeof input.repo !== "string" ||
        input.repo.toLowerCase() !== pr.repo.toLowerCase() ||
        input.number !== pr.number
      )
        throw Error("Wrong review")
      return readViewed()
    }
    const { path, body, line, side, startSide, startLine, viewed } = input
    if (typeof path !== "string") throw Error("Invalid file")
    const job = `${String(method)}\n${path}`
    if (pending.has(job)) throw Error("Another one for this file is still on its way.")
    const mark = method === "githubSetViewed"
    pending.add(job)
    try {
      let submit
      if (mark) {
        if (input.prId !== pr.id || typeof viewed !== "boolean") throw Error("Wrong pull request")
        submit = () => rpc("githubSetViewed", { prId: pr.id, path, viewed })
      } else {
        if (input.commitId !== pr.headSha) throw Error("The pull request has new commits. Try again.")
        if (
          method !== "githubCommentLines" ||
          typeof input.repo !== "string" ||
          input.repo.toLowerCase() !== pr.repo.toLowerCase() ||
          input.number !== pr.number ||
          typeof line !== "number" ||
          !Number.isSafeInteger(line) ||
          line < 1 ||
          (side !== "LEFT" && side !== "RIGHT") ||
          (startLine !== undefined &&
            (typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1)) ||
          (startSide !== undefined && startSide !== "LEFT" && startSide !== "RIGHT") ||
          typeof body !== "string" ||
          !body.trim()
        )
          throw Error("Invalid review comment")
        if (body.length > 65536) throw Error("It's longer than GitHub allows.")
        const key = postKey(input)
        submit = () => {
          posting.add(key)
          return rpc("githubCommentLines", {
            ...{ ...ref, path, commitId: pr.headSha, body },
            ...{ line, side, startSide, startLine },
          }).finally(() => posting.delete(key))
        }
      }
      await (mark ? requireMark(path) : requireShown(path, diffPaths))
      const result = await rpc("githubPullRequest", ref).catch(() => {
        throw Error("Loom couldn't check the pull request first.")
      })
      if (!active()) throw Error(left)
      const latest = result.pr
      if (result.status !== "ok" || !latest) throw Error(unchecked(result))
      if (
        prKey(latest) !== prKey(pr) ||
        latest.id !== pr.id ||
        // A comment names the commit it was written against, which GitHub keeps after a push. A viewed mark
        // applies to the file as it is now. Neither depends on the PR being open or on new commits in its base.
        (mark && latest.headSha !== pr.headSha) ||
        latest.base !== pr.base
      ) {
        moved?.()
        throw Error("The PR changed. Try again once the diff updates.")
      }
      if (!latest.viewer) throw Error("Loom couldn't verify your GitHub account.")
      if (latest.viewer !== account) {
        accounts.set(ctx, latest.viewer)
        moved?.()
        throw new AccountChanged(
          `GitHub is signed in as ${latest.viewer} now, not ${account}. Try again to use ${latest.viewer}.`,
        )
      }
      const posted = await submit().catch(() => ({ ok: false, output: mark ? LOST_MARK : LOST_COMMENT }))
      if (!mark && (posted.ok || unconfirmed(posted.output))) refresh()
      return posted
    } finally {
      pending.delete(job)
    }
  }
  return request
}
module.exports = { AccountChanged, diffReview, isPosting }
