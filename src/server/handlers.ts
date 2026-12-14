import type { createAgentPrs } from "./agent-prs"
import { createActivityHandlers } from "./activity-handlers"
import { appHandlers } from "./app-handlers"
import { changesHandlers } from "./changes-handlers"
import type { InputOf, Server } from "./context"
import { folderHandlers } from "./folder-handlers"
import { githubHandlers } from "./github-handlers"
import { linearHandlers } from "./linear-handlers"
import type { RepoOperations } from "./repo-operations"

/** Every Loom RPC method's handler. */
export const createHandlers = (
  server: Server,
  operations: RepoOperations,
  agentPrs: ReturnType<typeof createAgentPrs>,
) => {
  const { handlers, record } = createActivityHandlers(server)
  const folder = folderHandlers(server, operations)
  const changes = changesHandlers(server)
  const github = githubHandlers(server, operations)
  return {
    ...folder,
    ...changes,
    ...github,
    ...handlers,
    gitPull: (input: InputOf<"gitPull">) => record(input.directory, "pull", () => folder.gitPull(input)),
    gitPush: (input: InputOf<"gitPush">) => record(input.directory, "push", () => folder.gitPush(input)),
    gitSwitch: (input: InputOf<"gitSwitch">) => record(input.directory, "switch", () => folder.gitSwitch(input)),
    gitMergeBase: (input: InputOf<"gitMergeBase">) =>
      record(input.directory, input.rebase ? "rebase" : "merge", () => folder.gitMergeBase(input)),
    githubReviewCheckout: (input: InputOf<"githubReviewCheckout">) =>
      record(input.directory, "review", () => github.githubReviewCheckout(input)),
    gitDiscardAll: (input: InputOf<"gitDiscardAll">) =>
      record(input.directory, "discard", () => changes.gitDiscardAll(input)),
    gitCommit: (input: InputOf<"gitCommit">) =>
      record(input.directory, input.push ? "commitPush" : "commit", () => changes.gitCommit(input)),
    ...linearHandlers(server),
    ...appHandlers(server),
    ...agentPrs.handlers,
  }
}

/** The handlers with the types they really take and return, which the GUI's client is typed from. */
export type ServerHandlers = ReturnType<typeof createHandlers>
