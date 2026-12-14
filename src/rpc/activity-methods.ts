import { directory, methods, result } from "./schemas"

const text = { type: "string" } as const
const backup = {
  type: "object",
  properties: { directory, sha: text },
  required: ["directory", "sha"],
  additionalProperties: false,
} as const
export const activityMethods = methods({
  gitActivity: {
    input: { type: "object", properties: { directory }, required: ["directory"], additionalProperties: false },
    output: {
      type: "object",
      properties: {
        temporary: { type: "boolean" },
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              directory,
              action: text,
              at: { type: "number" },
              duration: { type: "number" },
              ok: { type: "boolean" },
              before: text,
              after: text,
              from: text,
              to: text,
              backup: text,
              restored: text,
              destination: text,
              reason: text,
              available: { type: "boolean" },
              reflog: { type: "boolean" },
              subject: text,
            },
            required: ["directory", "action", "at", "duration", "ok", "before", "after", "from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["entries"],
      additionalProperties: false,
    },
  },
  gitInspectBackup: {
    input: backup,
    output: {
      type: "object",
      properties: {
        sections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["staged", "unstaged", "untracked"] },
              files: { type: "array", items: text },
              patch: text,
            },
            required: ["kind", "files", "patch"],
            additionalProperties: false,
          },
        },
        blocked: text,
      },
      required: ["sections"],
      additionalProperties: false,
    },
  },
  gitRestoreBackup: {
    input: {
      ...backup,
      properties: { ...backup.properties, separate: { type: "boolean" } },
      required: ["directory", "sha", "separate"],
    },
    output: result,
  },
})
