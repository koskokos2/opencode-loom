import { Plugin } from "@opencode/plugin"
import { Loom } from "./rpc"
import { createAgentPrs } from "./server/agent-prs"
import { asLoomHandlers, createServer } from "./server/context"
import { createHandlers } from "./server/handlers"
import { createRepoOperations } from "./server/repo-operations"

export default Plugin.define({
  // Kept from the plugin's first name: the app keys saved settings and panel tabs by this id.
  id: "opencode-worktree-sidebar",
  async setup(ctx) {
    const server = createServer(ctx, () => registration)
    const operations = createRepoOperations(server)
    const agentPrs = createAgentPrs(server)
    const registration = await ctx.rpc.register(Loom, asLoomHandlers(createHandlers(server, operations, agentPrs)))
    await agentPrs.install()
    return agentPrs.stop
  },
})
