// @ts-check
/**
 * OpenCode validates both sides against Loom's schemas before returning output.
 * @param {RpcTransport} server
 */
function loomRpc(server) {
  /** @template {keyof RpcResults} K @param {K} method @param {RpcInput<K>} input @param {string} [directory] @returns {Promise<RpcResults[K]>} */
  return async (method, input, directory) => {
    const reply = await server.RpcAsync("opencode-worktree-sidebar", method, input, {
      server: "local",
      ...(directory ? { directory } : {}),
    })
    if (!reply.ok || !reply.json?.output) throw new Error(`Loom server could not complete ${method}`)
    return reply.json.output
  }
}

module.exports = { loomRpc }
