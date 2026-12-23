import type { Rpc } from "@opencode/plugin/rpc"
export const IMAGE_SIDE = {
  type: "object",
  properties: {
    size: { type: "number" },
    data: { type: "string" },
    lfs: { type: "boolean" },
    reason: { type: "string", enum: ["tooLarge", "lfsMissing"] },
  },
  required: ["size"],
  additionalProperties: false,
} as const

export const directory = { type: "string" } as const
export const CHANGED_FILES = {
  type: "array",
  items: {
    type: "object",
    properties: {
      path: { type: "string" },
      oldPath: { type: "string" },
      staged: { type: "string" },
      unstaged: { type: "string" },
      stagedAdded: { type: "number" },
      stagedDeleted: { type: "number" },
      unstagedAdded: { type: "number" },
      unstagedDeleted: { type: "number" },
      binary: { type: "boolean" },
      stamp: { type: "string" },
    },
    required: ["path", "stagedAdded", "stagedDeleted", "unstagedAdded", "unstagedDeleted", "binary"],
    additionalProperties: false,
  },
} as const
export const runID = { type: "string" } as const

export const result = {
  type: "object",
  properties: { ok: { type: "boolean" }, output: { type: "string" } },
  required: ["ok", "output"],
  additionalProperties: false,
} as const

const pullRequestSchema = {
  type: "object",
  properties: {
    repo: { type: "string" },
    number: { type: "number" },
    title: { type: "string" },
    url: { type: "string" },
    draft: { type: "boolean" },
    branch: { type: "string" },
    updated: { type: "number" },
    review: { type: "string" },
    checks: { type: "string" },
    comments: { type: "number" },
    unresolved: { type: "number" },
    waiting: { type: "number" },
    moreThreads: { type: "boolean" },
    author: { type: "string" },
    reviewers: { type: "array", items: { type: "string" } },
    headSha: { type: "string" },
    base: { type: "string" },
    fork: { type: "boolean" },
    id: { type: "string" },
  },
  required: [
    "repo",
    "number",
    "title",
    "url",
    "draft",
    "branch",
    "updated",
    "review",
    "checks",
    "comments",
    "unresolved",
  ],
  additionalProperties: false,
} as const

export const pullRequestsInput = {
  type: "object",
  properties: { directories: { type: "array", items: { type: "string" } } },
  required: ["directories"],
  additionalProperties: false,
} as const

export const pullRequestsOutput = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "missing", "logged-out", "error"] },
    message: { type: "string" },
    notice: { type: "string" },
    repos: { type: "array", items: { type: "string" } },
    folders: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
    prs: { type: "array", items: pullRequestSchema },
    requested: { type: "array", items: pullRequestSchema },
    partial: { type: "boolean" },
  },
  required: ["status", "repos", "folders", "prs"],
  additionalProperties: false,
} as const

export const sprintPullRequestsOutput = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "unavailable", "needs-auth", "missing", "logged-out", "error"] },
    message: { type: "string" },
    cycles: {
      type: "array",
      items: {
        type: "object",
        properties: { team: { type: "string" }, name: { type: "string" }, endsAt: { type: "number" } },
        required: ["team", "name", "endsAt"],
        additionalProperties: false,
      },
    },
    tickets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          url: { type: "string" },
          status: { type: "string" },
          statusType: { type: "string" },
          assignee: { type: "string" },
          team: { type: "string" },
          prs: {
            type: "array",
            items: {
              ...pullRequestSchema,
              properties: {
                ...pullRequestSchema.properties,
                state: { type: "string", enum: ["open", "merged", "closed"] },
              },
              required: [...pullRequestSchema.required, "state"],
            },
          },
        },
        required: ["id", "title", "url", "status", "statusType", "team", "prs"],
        additionalProperties: false,
      },
    },
    folders: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
    at: { type: "number" },
    refreshing: { type: "boolean" },
    progress: {
      type: "object",
      properties: {
        step: { type: "string", enum: ["tickets", "links"] },
        done: { type: "number" },
        total: { type: "number" },
      },
      required: ["step"],
      additionalProperties: false,
    },
    refreshError: { type: "string" },
  },
  required: ["status", "cycles", "tickets", "folders"],
  additionalProperties: false,
} as const

export const AGENT_PR = {
  type: "object",
  properties: {
    repo: { type: "string" },
    number: { type: "number" },
    auto: { type: "boolean" },
    at: { type: "number" },
  },
  required: ["repo", "number", "auto", "at"],
  additionalProperties: false,
} as const

export const gitState = {
  type: "object",
  properties: {
    directory,
    branch: { type: "string" },
    head: { type: "string" },
    behind: { type: "number" },
    upstream: { type: "string" },
    base: { type: "string" },
    baseBehind: { type: "number" },
    ahead: { type: "number" },
    tracking: { type: "string" },
    pushes: { type: "string" },
    changes: { type: "number" },
    unstaged: { type: "number" },
    watched: { type: "boolean" },
  },
  required: ["directory", "changes", "watched"],
  additionalProperties: false,
} as const

export const gitCheck = {
  type: "object",
  properties: {
    directory,
    durationMs: { type: "number" },
    checkedAt: { type: "number" },
    watcher: {
      type: "object",
      properties: {
        config: { type: "string", enum: ["configured", "off", "hook", "unavailable"] },
        daemon: { type: "string", enum: ["running", "stopped", "unsupported", "incompatible", "unavailable"] },
        scope: { type: "string" },
      },
      required: ["config", "daemon"],
      additionalProperties: false,
    },
  },
  required: ["directory", "durationMs", "checkedAt"],
  additionalProperties: false,
} as const

/** A group of the Loom RPC's methods, typed as exactly as if written inside `Rpc.define`. */
export const methods = <const M extends Readonly<Record<string, Rpc.PortableMethod>>>(group: M) => group
