import { AGENT_PR, directory, methods, pullRequestsInput, pullRequestsOutput, result, runID } from "./schemas"

/** The Loom RPC's GitHub methods: pull request lists, details, reviews and actions, and the PRs agents offer. */
export const githubMethods = methods({
  githubRateLimit: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: {
        rate: {
          type: "object",
          properties: { remaining: { type: "number" }, limit: { type: "number" } },
          required: ["remaining", "limit"],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  githubOlderConversation: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        cursors: {
          type: "object",
          properties: { comments: { type: "string" }, reviews: { type: "string" } },
          additionalProperties: false,
        },
      },
      required: ["repo", "number", "cursors"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
        message: { type: "string" },
        conversation: { type: "array" },
        more: { type: "object" },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  githubEarlierThreadComments: {
    input: {
      type: "object",
      properties: { threadId: { type: "string" }, cursor: { type: "string" } },
      required: ["threadId", "cursor"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
        message: { type: "string" },
        comments: { type: "array" },
        cursor: { type: "string" },
      },
      required: ["status", "comments"],
      additionalProperties: false,
    },
  },

  githubPullRequest: {
    input: {
      type: "object",
      properties: { repo: { type: "string" }, number: { type: "number" } },
      required: ["repo", "number"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
        message: { type: "string" },
        pr: { type: "object" },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  // What the PR panel's header shows and its diff is read from, faster than the full details. `pr` is absent when GitHub couldn't be read;
  // githubPullRequest reports why.
  githubPullRequestSummary: {
    input: {
      type: "object",
      properties: { repo: { type: "string" }, number: { type: "number" } },
      required: ["repo", "number"],
      additionalProperties: false,
    },
    output: { type: "object", properties: { pr: { type: "object" } }, additionalProperties: false },
  },

  githubResolveThread: {
    input: {
      type: "object",
      properties: { threadId: { type: "string" }, resolved: { type: "boolean" } },
      required: ["threadId", "resolved"],
      additionalProperties: false,
    },
    output: result,
  },

  githubSetCommentTask: {
    input: {
      type: "object",
      properties: {
        id: { type: "string" },
        index: { type: "number" },
        checked: { type: "boolean" },
        expected: { type: "string" },
      },
      required: ["id", "index", "checked", "expected"],
      additionalProperties: false,
    },
    output: result,
  },

  githubEditComment: {
    input: {
      type: "object",
      properties: { id: { type: "string" }, body: { type: "string" }, expected: { type: "string" } },
      required: ["id", "body", "expected"],
      additionalProperties: false,
    },
    output: result,
  },

  githubDeleteComment: {
    input: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    output: result,
  },

  githubCommitSuggestion: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        branch: { type: "string" },
        path: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
        original: { type: "array", items: { type: "string" } },
        replacement: { type: "array", items: { type: "string" } },
        message: { type: "string" },
      },
      required: ["repo", "branch", "path", "startLine", "endLine", "original", "replacement", "message"],
      additionalProperties: false,
    },
    output: result,
  },

  githubReplyThread: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        replyTo: { type: "number" },
        body: { type: "string" },
      },
      required: ["repo", "number", "replyTo", "body"],
      additionalProperties: false,
    },
    output: result,
  },

  githubMarkReady: {
    input: {
      type: "object",
      properties: { prId: { type: "string" } },
      required: ["prId"],
      additionalProperties: false,
    },
    output: result,
  },

  githubUpdateBranch: {
    input: {
      type: "object",
      properties: {
        prId: { type: "string" },
        sha: { type: "string" },
        method: { type: "string", enum: ["merge", "rebase"] },
      },
      required: ["prId", "sha", "method"],
      additionalProperties: false,
    },
    output: result,
  },

  githubRerunChecks: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        runs: { type: "array", items: { type: "number" } },
        job: { type: "number" },
        failed: { type: "boolean" },
      },
      required: ["repo"],
      additionalProperties: false,
    },
    output: {
      ...result,
      // The runs GitHub wouldn't start although it started others.
      properties: { ...result.properties, refused: { type: "array", items: { type: "number" } } },
    },
  },

  githubCommentLines: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        commitId: { type: "string" },
        path: { type: "string" },
        line: { type: "number" },
        side: { type: "string", enum: ["LEFT", "RIGHT"] },
        startLine: { type: "number" },
        startSide: { type: "string", enum: ["LEFT", "RIGHT"] },
        body: { type: "string" },
      },
      required: ["repo", "number", "commitId", "path", "line", "side", "body"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { ok: { type: "boolean" }, output: { type: "string" }, url: { type: "string" } },
      required: ["ok", "output"],
      additionalProperties: false,
    },
  },

  githubMergePullRequest: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        sha: { type: "string" },
        method: { type: "string", enum: ["merge", "squash", "rebase"] },
        title: { type: "string" },
        branch: { type: "string" },
        deleteBranch: { type: "boolean" },
      },
      required: ["repo", "number", "sha", "method"],
      additionalProperties: false,
    },
    output: {
      ...result,
      properties: { ...result.properties, pending: { type: "string", enum: ["queued", "auto", "pending"] } },
    },
  },

  githubViewedFiles: {
    input: {
      type: "object",
      properties: { repo: { type: "string" }, number: { type: "number" } },
      required: ["repo", "number"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        output: { type: "string" },
        files: {
          type: "object",
          additionalProperties: { type: "string", enum: ["VIEWED", "UNVIEWED", "DISMISSED"] },
        },
      },
      required: ["ok", "output", "files"],
      additionalProperties: false,
    },
  },

  githubPrFiles: {
    input: {
      type: "object",
      properties: { repo: { type: "string" }, number: { type: "number" } },
      required: ["repo", "number"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        output: { type: "string" },
        headSha: { type: "string" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              oldPath: { type: "string" },
              status: { type: "string", enum: ["A", "M", "D", "R", "C"] },
              added: { type: "number" },
              deleted: { type: "number" },
              patch: { type: "string" },
            },
            required: ["path", "status", "added", "deleted"],
            additionalProperties: false,
          },
        },
        truncated: { type: "boolean" },
      },
      required: ["ok", "output", "files", "truncated"],
      additionalProperties: false,
    },
  },

  githubSetViewed: {
    input: {
      type: "object",
      properties: { prId: { type: "string" }, path: { type: "string" }, viewed: { type: "boolean" } },
      required: ["prId", "path", "viewed"],
      additionalProperties: false,
    },
    output: result,
  },

  githubRequestChanges: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        body: { type: "string" },
        sha: { type: "string" },
      },
      required: ["repo", "number", "body", "sha"],
      additionalProperties: false,
    },
    output: result,
  },

  githubSetPullRequestState: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        state: { type: "string", enum: ["closed", "open"] },
        comment: { type: "string" },
      },
      required: ["repo", "number", "state"],
      additionalProperties: false,
    },
    output: result,
  },

  githubApprovePullRequest: {
    input: {
      type: "object",
      properties: { repo: { type: "string" }, number: { type: "number" }, sha: { type: "string" } },
      required: ["repo", "number", "sha"],
      additionalProperties: false,
    },
    output: result,
  },

  githubCommentPullRequest: {
    input: {
      type: "object",
      properties: {
        repo: { type: "string" },
        number: { type: "number" },
        body: { type: "string" },
      },
      required: ["repo", "number", "body"],
      additionalProperties: false,
    },
    output: result,
  },

  githubPullRequests: {
    input: pullRequestsInput,
    output: pullRequestsOutput,
  },

  githubPullRequestList: {
    input: {
      type: "object",
      properties: {
        directories: { type: "array", items: { type: "string" } },
        only: { type: "string", enum: ["mine", "requested"] },
      },
      required: ["directories", "only"],
      additionalProperties: false,
    },
    output: pullRequestsOutput,
  },

  githubPullRequestStatuses: {
    input: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } }, merge: { type: "boolean" } },
      required: ["ids"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "error"] },
        message: { type: "string" },
        statuses: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { review: { type: "string" }, checks: { type: "string" }, mergeState: { type: "string" } },
            required: ["review", "checks"],
            additionalProperties: false,
          },
        },
      },
      required: ["status", "statuses"],
      additionalProperties: false,
    },
  },

  githubBranchPullRequests: {
    input: {
      type: "object",
      properties: {
        folders: {
          type: "array",
          items: {
            type: "object",
            properties: { directory, branch: { type: "string" } },
            required: ["directory", "branch"],
            additionalProperties: false,
          },
        },
      },
      required: ["folders"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
        prs: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              repo: { type: "string" },
              branch: { type: "string" },
              number: { type: "number" },
              title: { type: "string" },
              url: { type: "string" },
              base: { type: "string" },
              state: { type: "string", enum: ["draft", "open", "merged"] },
              id: { type: "string" },
              headSha: { type: "string" },
              baseSha: { type: "string" },
              review: { type: "string" },
              checks: { type: "string" },
              mergeState: { type: "string" },
              waiting: { type: "number" },
              moreThreads: { type: "boolean" },
              approvals: { type: "number" },
              othersCommentedAt: { type: "number" },
              byOthers: { type: "boolean" },
            },
            required: ["repo", "branch", "base", "number", "title", "url", "state"],
            additionalProperties: false,
          },
        },
      },
      required: ["status", "prs"],
      additionalProperties: false,
    },
  },

  // Each folder's GitHub repo, from its `origin`, and the repos of all its remotes, such as a fork's `upstream`;
  // folders without one are left out.
  githubFolderRepos: {
    input: {
      type: "object",
      properties: { directories: { type: "array", items: directory } },
      required: ["directories"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        repos: { type: "object", additionalProperties: { type: "string" } },
        remotes: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
      },
      required: ["repos"],
      additionalProperties: false,
    },
  },

  // The pull requests the agent recently created or showed in each of these sessions, oldest first; sessions without
  // any are left out.
  agentPrs: {
    input: {
      type: "object",
      properties: { sessionIDs: { type: "array", items: { type: "string" } } },
      required: ["sessionIDs"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { prs: { type: "object", additionalProperties: { type: "array", items: AGENT_PR } } },
      required: ["prs"],
      additionalProperties: false,
    },
  },

  githubSearchReviewPrs: {
    input: {
      type: "object",
      properties: { directory, query: { type: "string" } },
      required: ["directory", "query"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "missing", "logged-out", "error", "mismatch", "no-repo"] },
        message: { type: "string" },
        repo: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              repo: { type: "string" },
              number: { type: "number" },
              title: { type: "string" },
              url: { type: "string" },
              branch: { type: "string" },
              base: { type: "string" },
              author: { type: "string" },
              draft: { type: "boolean" },
              state: { type: "string", enum: ["open", "merged", "closed"] },
              fork: { type: "boolean" },
              updated: { type: "number" },
              id: { type: "string" },
            },
            required: [
              "repo",
              "number",
              "title",
              "url",
              "branch",
              "base",
              "author",
              "draft",
              "state",
              "fork",
              "updated",
            ],
            additionalProperties: false,
          },
        },
      },
      required: ["status", "items"],
      additionalProperties: false,
    },
  },

  githubReviewCheckout: {
    input: {
      type: "object",
      properties: { directory, runID, repo: { type: "string" }, number: { type: "number" } },
      required: ["directory", "runID", "repo", "number"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        reason: { type: "string", enum: ["dirty", "worktree", "mismatch", "error"] },
        output: { type: "string" },
        branch: { type: "string" },
        base: { type: "string" },
        worktree: { type: "string" },
      },
      required: ["ok", "output"],
      additionalProperties: false,
    },
  },
})
