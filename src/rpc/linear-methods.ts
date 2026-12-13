import { methods, result, sprintPullRequestsOutput } from "./schemas"

/** The Loom RPC's Linear methods: sign-in, teams and the sprint's tickets with their pull requests. */
export const linearMethods = methods({
  linearAvailable: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: { available: { type: "boolean" } },
      required: ["available"],
      additionalProperties: false,
    },
  },

  linearAuth: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["none", "connected", "pending", "disabled", "needs_auth", "failed"] },
        server: { type: "string" },
        message: { type: "string" },
        canSignIn: { type: "boolean" },
        method: { type: "string", enum: ["oauth", "key", "external", "env"] },
        account: { type: "string" },
        viewer: {
          type: "object",
          properties: { name: { type: "string" }, email: { type: "string" } },
          required: ["name"],
          additionalProperties: false,
        },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  linearSignIn: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "unavailable"] },
        attemptID: { type: "string" },
        url: { type: "string" },
        mode: { type: "string", enum: ["auto", "code"] },
        paste: { type: "boolean" },
        expires: { type: "number" },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  linearSignInStatus: {
    input: {
      type: "object",
      properties: { attemptID: { type: "string" } },
      required: ["attemptID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "complete", "failed", "expired"] },
        message: { type: "string" },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  linearSignInComplete: {
    input: {
      type: "object",
      properties: { attemptID: { type: "string" }, code: { type: "string" } },
      required: ["attemptID", "code"],
      additionalProperties: false,
    },
    output: result,
  },

  linearSignInCancel: {
    input: {
      type: "object",
      properties: { attemptID: { type: "string" } },
      required: ["attemptID"],
      additionalProperties: false,
    },
    output: { type: "object", properties: {}, additionalProperties: false },
  },

  linearTeams: {
    input: {
      type: "object",
      properties: { fresh: { type: "boolean" } },
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "unavailable", "needs-auth", "error"] },
        message: { type: "string" },
        teams: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              key: { type: "string" },
              name: { type: "string" },
              cycle: { type: "string" },
            },
            required: ["id", "key", "name"],
            additionalProperties: false,
          },
        },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },

  linearSprintPrs: {
    input: {
      type: "object",
      properties: {
        directories: { type: "array", items: { type: "string" } },
        force: { type: "boolean" },
        /** Linear team ids to leave out. */
        hiddenTeams: { type: "array", items: { type: "string" } },
        /** Only the latest result, without starting a refresh. */
        poll: { type: "boolean" },
      },
      required: ["directories"],
      additionalProperties: false,
    },
    output: sprintPullRequestsOutput,
  },
})
