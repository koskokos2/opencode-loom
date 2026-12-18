// @ts-check
/** @typedef {{directories:string[],fresh?:boolean,requestID?:string}} GitInput */
/** @typedef {{states:GitState[]}} GitResult */

/**
 * Rune supplies the transport. Keep the method names and payloads tied to the
 * same server handlers as the browser client.
 * @param {{RpcAsync(id:string, method:"gitState", input:GitInput, options:{server:string}):Promise<{ok:boolean,json?:{output?:GitResult}}>}} server
 */
function loomRpc(server) {
  return {
    /** @param {GitInput} input */
    async gitState(input) {
      const reply = await server.RpcAsync("opencode-worktree-sidebar", "gitState", input, { server: "local" })
      if (!reply.ok || !Array.isArray(reply.json?.output?.states)) throw new Error("Invalid Git status response")
      return reply.json.output
    },
  }
}

module.exports = { loomRpc }
