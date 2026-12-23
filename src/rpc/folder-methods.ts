import { GIT_STATUS_PRIORITY } from "./git-types"
import { directory, gitCheck, gitState, methods, result, runID } from "./schemas"

/**
 * The Loom RPC's methods for the sidebar's folder rows: git state, branches, background fetch and repository health,
 * and pull, push, switch and merge.
 */
export const folderMethods = methods({
  gitInfo: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: {
        version: { type: "string" },
        executable: { type: "string" },
        watcherSupported: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },

  gitState: {
    input: {
      type: "object",
      properties: {
        directories: { type: "array", items: directory },
        priorities: {
          type: "object",
          additionalProperties: { type: "integer", enum: Object.values(GIT_STATUS_PRIORITY) },
        },
        requestID: { type: "string" },
        fresh: { type: "boolean" },
        refreshWatcher: { type: "boolean" },
        bases: {
          type: "array",
          items: {
            type: "object",
            properties: { directory, branch: directory, base: directory, head: { type: "string" } },
            required: ["directory", "branch"],
            additionalProperties: false,
          },
        },
      },
      required: ["directories"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        states: { type: "array", items: gitState },
        checks: { type: "array", items: gitCheck },
      },
      required: ["states"],
      additionalProperties: false,
    },
  },

  gitBranches: {
    input: {
      type: "object",
      properties: { directory },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        current: { type: "string" },
        /** The remote's default branch, from origin/HEAD. */
        defaultBranch: { type: "string" },
        /** In a linked worktree, the branch it was made for. */
        home: { type: "string" },
        branches: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, remote: { type: "boolean" }, worktree: { type: "string" } },
            required: ["name", "remote"],
            additionalProperties: false,
          },
        },
      },
      required: ["branches"],
      additionalProperties: false,
    },
  },

  /** Worktrees and repositories inside a folder, relative to it, that deleting the folder would delete too. */
  gitNested: {
    input: {
      type: "object",
      properties: { directory },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        worktrees: { type: "array", items: { type: "string" } },
        repositories: { type: "array", items: { type: "string" } },
        /** False when some subfolders couldn't be looked through. */
        complete: { type: "boolean" },
        /** The work submodules would lose, for a worktree git only deletes by force because of them. */
        submodules: {
          type: "object",
          properties: { unsaved: { type: "array", items: { type: "string" } }, complete: { type: "boolean" } },
          required: ["unsaved", "complete"],
          additionalProperties: false,
        },
      },
      required: ["worktrees", "repositories", "complete"],
      additionalProperties: false,
    },
  },

  gitFetch: {
    input: {
      type: "object",
      properties: { directories: { type: "array", items: { type: "string" } }, periodMs: { type: "number" } },
      required: ["directories"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { fetched: { type: "array", items: { type: "string" } } },
      required: ["fetched"],
      additionalProperties: false,
    },
  },

  gitHealth: {
    input: {
      type: "object",
      properties: {
        directories: { type: "array", items: { type: "string" } },
        branches: { type: "number" },
        stashes: { type: "number" },
        fresh: { type: "boolean" },
      },
      required: ["directories", "branches", "stashes"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        repos: {
          type: "array",
          items: {
            type: "object",
            properties: {
              repo: { type: "string" },
              directory: { type: "string" },
              name: { type: "string" },
              issues: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    kind: {
                      type: "string",
                      enum: ["branches", "stashes", "looseObjects", "packs", "gcFailed", "warnings"],
                    },
                    count: { type: "number" },
                  },
                  required: ["kind"],
                  additionalProperties: false,
                },
              },
              details: { type: "string" },
            },
            required: ["repo", "directory", "name", "issues", "details"],
            additionalProperties: false,
          },
        },
      },
      required: ["repos"],
      additionalProperties: false,
    },
  },

  gitPull: {
    input: {
      type: "object",
      properties: { directory, runID, stash: { type: "boolean" } },
      required: ["directory", "runID"],
      additionalProperties: false,
    },
    output: {
      ...result,
      properties: {
        ...result.properties,
        stashBackup: { type: "string" },
        mergeStep: { type: "string", enum: ["merge", "reapply"] },
      },
    },
  },

  gitPush: {
    input: {
      type: "object",
      properties: { directory, runID },
      required: ["directory", "runID"],
      additionalProperties: false,
    },
    output: result,
  },

  gitSwitch: {
    input: {
      type: "object",
      properties: {
        directory,
        runID,
        branch: { type: "string" },
        remote: { type: "boolean" },
        stash: { type: "boolean" },
      },
      required: ["directory", "runID", "branch", "remote"],
      additionalProperties: false,
    },
    output: {
      ...result,
      properties: {
        ...result.properties,
        stashBackup: { type: "string" },
        mergeStep: { type: "string", enum: ["reapply"] },
      },
    },
  },

  gitMergeBase: {
    input: {
      type: "object",
      properties: {
        directory,
        runID,
        branch: directory,
        base: directory,
        stash: { type: "boolean" },
        rebase: { type: "boolean" },
      },
      required: ["directory", "runID", "branch", "base", "stash"],
      additionalProperties: false,
    },
    output: {
      ...result,
      properties: {
        ...result.properties,
        stashBackup: { type: "string" },
        mergeStep: { type: "string", enum: ["merge", "reapply"] },
      },
    },
  },
})
