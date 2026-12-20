// @ts-check
/**
 * OpenCode validates both sides against Loom's schemas before returning output.
 * @param {RpcTransport} server
 * @param {()=>number} clock
 */
function loomRpc(server, clock = () => 0) {
  const state = { active: 0, github: 0, completed: 0, failed: 0, last: 0 }
  let lastRead = 0
  /** @template {keyof RpcResults} K @param {K} method @param {RpcInput<K>} input @param {string} [directory] @returns {Promise<RpcResults[K]>} */
  async function request(method, input, directory) {
    const now = clock()
    state.active++
    if (method.startsWith("github")) state.github++
    try {
      const reply = await server.RpcAsync("opencode-worktree-sidebar", method, input, {
        server: "local",
        ...(directory ? { directory } : {}),
      })
      if (!reply.ok || !reply.json?.output) throw new Error(`Loom server could not complete ${method}`)
      if (
        [
          "githubPullRequest",
          "githubPullRequestList",
          "githubBranchPullRequests",
          "githubPullRequestStatuses",
        ].includes(method) &&
        typeof reply.json.output === "object" &&
        "status" in reply.json.output &&
        reply.json.output.status === "ok"
      )
        lastRead = clock()
      return reply.json.output
    } catch (error) {
      state.failed++
      throw error
    } finally {
      state.active--
      if (method.startsWith("github")) state.github--
      state.completed++
      state.last = Math.max(0, clock() - now)
    }
  }
  request.metrics = () => ({ ...state })
  request.lastPrRead = () => lastRead
  return request
}

module.exports = { loomRpc }
