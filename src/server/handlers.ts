import type { createAgentPrs } from "./agent-prs"
import { appHandlers } from "./app-handlers"
import { changesHandlers } from "./changes-handlers"
import type { Server } from "./context"
import { folderHandlers } from "./folder-handlers"
import { githubHandlers } from "./github-handlers"
import { linearHandlers } from "./linear-handlers"
import type { RepoOperations } from "./repo-operations"

/** Every Loom RPC method's handler. */
export const createHandlers = (
  server: Server,
  operations: RepoOperations,
  agentPrs: ReturnType<typeof createAgentPrs>,
) => ({
  ...folderHandlers(server, operations),
  ...changesHandlers(server),
  ...githubHandlers(server, operations),
  ...server.activity.handlers,
  ...linearHandlers(server),
  ...appHandlers(server),
  ...agentPrs.handlers,
})

/** The handlers with the types they really take and return, which the GUI's client is typed from. */
export type ServerHandlers = ReturnType<typeof createHandlers>
