import { Plugin } from "@opencode/plugin"
import { Loom } from "./rpc"
import { createAgentPrs } from "./server/agent-prs"
import { appHandlers } from "./server/app-handlers"
import { changesHandlers } from "./server/changes-handlers"
import { asLoomHandlers, createServer } from "./server/context"
import { folderHandlers } from "./server/folder-handlers"
import { githubHandlers } from "./server/github-handlers"
import { linearHandlers } from "./server/linear-handlers"
import { createRepoOperations } from "./server/repo-operations"

export default Plugin.define({
  // Kept from the plugin's first name: the app keys saved settings and panel tabs by this id.
  id: "opencode-worktree-sidebar",
  async setup(ctx) {
    const server = createServer(ctx, () => registration)
    const operations = createRepoOperations(server)
    const agentPrs = createAgentPrs(server)
    const registration = await ctx.rpc.register(
      Loom,
      asLoomHandlers({
        ...folderHandlers(server, operations),
        ...changesHandlers(server),
        ...githubHandlers(server, operations),
        ...linearHandlers(server),
        ...appHandlers(server),
        ...agentPrs.handlers,
      }),
    )
    await agentPrs.install()
    return agentPrs.stop
  },
})
