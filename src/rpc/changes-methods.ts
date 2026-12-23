import { CHANGED_FILES, directory, IMAGE_SIDE, methods, result } from "./schemas"

/** The Loom RPC's methods for the Changes panel: changed files, commits and diffs, staging, and committing. */
export const changesMethods = methods({
  gitChanges: {
    input: {
      type: "object",
      properties: { directory, since: { type: "string" } },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        branch: { type: "string" },
        total: { type: "number" },
        truncated: { type: "boolean" },
        version: { type: "string" },
        unchanged: { type: "boolean" },
        files: CHANGED_FILES,
      },
      required: ["files", "total", "truncated"],
      additionalProperties: false,
    },
  },

  gitFileDiff: {
    input: {
      type: "object",
      properties: {
        directory,
        path: { type: "string" },
        oldPath: { type: "string" },
        mode: { type: "string", enum: ["unstaged", "staged", "all", "range"] },
        untracked: { type: "boolean" },
        ignoreWhitespace: { type: "boolean" },
        from: { type: "string" },
        to: { type: "string" },
      },
      required: ["directory", "path", "mode", "untracked"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        patch: { type: "string" },
        binary: { type: "boolean" },
        tooLarge: { type: "boolean" },
        oldSize: { type: "number" },
        newSize: { type: "number" },
        lfs: { type: "boolean" },
        lfsMove: { type: "string", enum: ["in", "out"] },
      },
      required: ["patch", "binary", "tooLarge"],
      additionalProperties: false,
    },
  },

  gitFileImage: {
    input: {
      type: "object",
      properties: {
        directory,
        path: { type: "string" },
        oldPath: { type: "string" },
        mode: { type: "string", enum: ["unstaged", "staged", "all", "range"] },
        untracked: { type: "boolean" },
        from: { type: "string" },
        to: { type: "string" },
      },
      required: ["directory", "path", "mode", "untracked"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { old: IMAGE_SIDE, new: IMAGE_SIDE },
      additionalProperties: false,
    },
  },

  gitCommits: {
    input: {
      type: "object",
      // `baseSha`: GitHub's tip of the PR's base branch; when it exists locally the branch is measured from it.
      // `head`: a full commit id to measure instead of the checked-out HEAD, such as a fetched PR's head.
      properties: { directory, base: { type: "string" }, baseSha: { type: "string" }, head: { type: "string" } },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        base: { type: "string" },
        from: { type: "string" },
        head: { type: "string" },
        baseSha: { type: "string" },
        added: { type: "number" },
        deleted: { type: "number" },
        commits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              sha: { type: "string" },
              subject: { type: "string" },
              added: { type: "number" },
              deleted: { type: "number" },
              time: { type: "number" },
            },
            required: ["sha", "subject", "added", "deleted"],
            additionalProperties: false,
          },
        },
      },
      required: ["commits", "added", "deleted"],
      additionalProperties: false,
    },
  },

  // Fetches a PR's head commit (and its base branch, when GitHub's base commit is missing) from the folder's origin,
  // without checking anything out. A local `headSha` is used without asking the remote. `head` is the commit to show;
  // "mismatch" means origin is another repo.
  gitFetchPr: {
    input: {
      type: "object",
      properties: {
        directory,
        repo: { type: "string" },
        number: { type: "number" },
        headSha: { type: "string" },
        base: { type: "string" },
        baseSha: { type: "string" },
      },
      required: ["directory", "repo", "number"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        head: { type: "string" },
        reason: { type: "string", enum: ["mismatch", "error"] },
        output: { type: "string" },
      },
      required: ["ok"],
      additionalProperties: false,
    },
  },

  gitRangeFiles: {
    input: {
      type: "object",
      properties: { directory, from: { type: "string" }, to: { type: "string" } },
      required: ["directory", "from", "to"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { files: CHANGED_FILES, total: { type: "number" } },
      required: ["files", "total"],
      additionalProperties: false,
    },
  },

  // Commits on each side of HEAD and another commit, with the branch HEAD is on; all are omitted when that commit
  // isn't in the folder.
  gitCompare: {
    input: {
      type: "object",
      properties: { directory, sha: { type: "string" } },
      required: ["directory", "sha"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { ahead: { type: "number" }, behind: { type: "number" }, branch: { type: "string" } },
      additionalProperties: false,
    },
  },

  gitCommit: {
    input: {
      type: "object",
      properties: {
        directory,
        message: { type: "string" },
        push: { type: "boolean" },
        snapshot: { type: "string", minLength: 64, maxLength: 64 },
      },
      required: ["directory", "message"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        committed: { type: "boolean" },
        pushed: { type: "boolean" },
        changed: { type: "boolean" },
        output: { type: "string" },
      },
      required: ["ok", "committed", "pushed", "output"],
      additionalProperties: false,
    },
  },

  gitDraftCommit: {
    input: {
      type: "object",
      // `instructions` replaces the built-in guidance for the message; the changes are appended either way.
      properties: { directory, instructions: { type: "string", maxLength: 8000 }, shipping: { type: "boolean" } },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        message: { type: "string" },
        snapshot: { type: "string" },
        output: { type: "string" },
      },
      required: ["ok", "message", "output"],
      additionalProperties: false,
    },
  },

  gitApplyPatch: {
    input: {
      type: "object",
      properties: {
        directory,
        patch: { type: "string" },
        target: { type: "string", enum: ["stage", "unstage", "discard"] },
      },
      required: ["directory", "patch", "target"],
      additionalProperties: false,
    },
    output: result,
  },

  gitStage: {
    input: {
      type: "object",
      properties: { directory, paths: { type: "array", items: { type: "string" } } },
      required: ["directory", "paths"],
      additionalProperties: false,
    },
    output: result,
  },

  gitUnstage: {
    input: {
      type: "object",
      properties: { directory, paths: { type: "array", items: { type: "string" } } },
      required: ["directory", "paths"],
      additionalProperties: false,
    },
    output: result,
  },

  gitRevert: {
    input: {
      type: "object",
      properties: {
        directory,
        tracked: { type: "array", items: { type: "string" } },
        untracked: { type: "array", items: { type: "string" } },
      },
      required: ["directory", "tracked", "untracked"],
      additionalProperties: false,
    },
    output: result,
  },

  gitDiscardAll: {
    input: {
      type: "object",
      properties: { directory },
      required: ["directory"],
      additionalProperties: false,
    },
    output: {
      ...result,
      properties: {
        ...result.properties,
        stashBackup: { type: "string" },
        remaining: { type: "array", items: { type: "string" } },
      },
    },
  },
})
