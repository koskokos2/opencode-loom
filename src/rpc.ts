import { Rpc } from "@opencode/plugin/rpc"
import { activityMethods } from "./rpc/activity-methods"
import { appMethods } from "./rpc/app-methods"
import { changesMethods } from "./rpc/changes-methods"
import { folderMethods } from "./rpc/folder-methods"
import { githubMethods } from "./rpc/github-methods"
import { linearMethods } from "./rpc/linear-methods"
import { AGENT_PR, directory, gitCheck, gitState } from "./rpc/schemas"

// Kept from the plugin's first name: the app keys saved settings and panel tabs by the plugin id, which must match.
export const Loom = Rpc.define({
  id: "opencode-worktree-sidebar",
  methods: {
    ...activityMethods,
    ...folderMethods,
    ...changesMethods,
    ...githubMethods,
    ...linearMethods,
    ...appMethods,
  },
  events: {
    gitStateChecked: {
      schema: {
        type: "object",
        properties: { requestID: { type: "string" }, directory, state: gitState, check: gitCheck },
        required: ["requestID", "directory"],
        additionalProperties: false,
      },
    },
    // Sent when a background fetch of a repository succeeds, with every folder asked about that belongs to it.
    fetched: {
      schema: {
        type: "object",
        properties: { directories: { type: "array", items: { type: "string" } } },
        required: ["directories"],
        additionalProperties: false,
      },
    },
    // Sent after a stage, unstage, revert, commit, pull, push or branch switch, so every window showing that folder
    // refreshes.
    changed: {
      schema: {
        type: "object",
        properties: { directory: { type: "string" } },
        required: ["directory"],
        additionalProperties: false,
      },
    },
    output: {
      schema: {
        type: "object",
        properties: { runID: { type: "string" }, text: { type: "string" } },
        required: ["runID", "text"],
        additionalProperties: false,
      },
    },
    // The agent created or showed a pull request in a session; also kept for agentPrs.
    openPr: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" }, ...AGENT_PR.properties },
        required: ["sessionID", ...AGENT_PR.required],
        additionalProperties: false,
      },
    },
  },
})
