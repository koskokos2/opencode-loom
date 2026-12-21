const { prKey } = require("./generated/pr-queue")
/** @typedef {import("./pr-history").Detail} Detail */
/** @param {Rpc} rpc @param {import("./changes-embed").Binding} binding @param {Detail} pr @param {WindowContext} ctx @param {()=>void} refresh */
function diffReview(rpc, binding, pr, ctx, refresh) {
  const { Layout, Sessions } = ctx.services
  const ref = { repo: pr.repo, number: pr.number }
  const pending = new Set()
  let listed = new Set()
  let version = 0
  /** @param {unknown} method @param {Record<string,unknown>} input @param {()=>boolean} current */
  async function request(method, input, current) {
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
    if (!pr.viewer || !pr.id || !pr.headSha || !active()) throw Error("Unavailable review")
    if (method === "githubViewedFiles") {
      if (
        typeof input.repo !== "string" ||
        input.repo.toLowerCase() !== pr.repo.toLowerCase() ||
        input.number !== pr.number
      )
        throw Error("Wrong review")
      const token = ++version
      const result = await rpc("githubViewedFiles", ref)
      if (result.ok && token === version && active()) listed = new Set(Object.keys(result.files))
      return result
    }
    const { path, body, line, side, startSide, startLine, viewed } = input
    if (typeof path !== "string" || !listed.has(path) || pending.has(path)) throw Error("Unlisted review path")
    const mark = method === "githubSetViewed"
    pending.add(path)
    try {
      let submit
      if (mark) {
        if (input.prId !== pr.id || typeof viewed !== "boolean") throw Error("Wrong pull request")
        submit = () => rpc("githubSetViewed", { prId: pr.id, path, viewed })
      } else {
        if (
          method !== "githubCommentLines" ||
          input.commitId !== pr.headSha ||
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
          !body.trim() ||
          body.length > 65536
        )
          throw Error("Invalid review comment")
        submit = () =>
          rpc("githubCommentLines", { ...ref, path, commitId: pr.headSha, body, line, side, startSide, startLine })
      }
      const result = await rpc("githubPullRequest", ref)
      const latest = result.pr
      if (
        !active() ||
        !listed.has(path) ||
        result.status !== "ok" ||
        !latest ||
        prKey(latest) !== prKey(pr) ||
        latest.id !== pr.id ||
        latest.viewer !== pr.viewer ||
        latest.headSha !== pr.headSha ||
        latest.baseSha !== pr.baseSha ||
        latest.base !== pr.base ||
        latest.state !== pr.state
      )
        return { ok: false, output: "The PR or account changed. Refresh the diff." }
      const posted = await submit()
      if (posted.ok && !mark) refresh()
      return posted
    } finally {
      pending.delete(path)
    }
  }
  return request
}
module.exports = { diffReview }
