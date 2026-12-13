import { methods, result } from "./schemas"

/**
 * The Loom RPC's methods that aren't about git, GitHub or Linear: the quick action, clipboard, text polish and session
 * search.
 */
export const appMethods = methods({
  quickActionStatus: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: {
      type: "object",
      properties: { supported: { type: "boolean" }, installed: { type: "boolean" } },
      required: ["supported", "installed"],
      additionalProperties: false,
    },
  },

  installQuickAction: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: result,
  },

  readClipboard: {
    input: { type: "object", properties: {}, additionalProperties: false },
    output: { type: "string" },
  },

  polishText: {
    input: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1 },
        kind: { type: "string", enum: ["commit", "comment"] },
        instructions: { type: "string" },
      },
      required: ["text", "kind", "instructions"],
      additionalProperties: false,
    },
    output: { type: "string" },
  },

  // Searches the text of sessions, in every project or the one this location belongs to; an empty query only
  // reports whether search is available.
  sessionTextSearch: {
    input: {
      type: "object",
      properties: { query: { type: "string" }, scope: { type: "string", enum: ["all", "project"] } },
      required: ["query"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "unavailable", "unsupported", "error"] },
        message: { type: "string" },
        limited: { type: "boolean" },
        results: {
          type: "array",
          items: {
            type: "object",
            properties: {
              sessionID: { type: "string" },
              title: { type: "string" },
              directory: { type: "string" },
              updated: { type: "number" },
              archived: { type: "boolean" },
              fork: { type: "boolean" },
              matches: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    kind: { type: "string", enum: ["user", "assistant", "compaction", "title"] },
                    time: { type: "number" },
                    session: { type: "string" },
                    messageID: { type: "string" },
                    subagent: { type: "boolean" },
                  },
                  required: ["text", "kind"],
                  additionalProperties: false,
                },
              },
              partial: { type: "boolean" },
            },
            required: ["sessionID", "title", "directory", "updated", "archived", "fork", "matches"],
            additionalProperties: false,
          },
        },
      },
      required: ["status", "results"],
      additionalProperties: false,
    },
  },

  // The messages around one history search match, for its preview.
  sessionTextRead: {
    input: {
      type: "object",
      properties: { sessionID: { type: "string" }, messageID: { type: "string" } },
      required: ["sessionID", "messageID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["ok", "unavailable", "error"] },
        message: { type: "string" },
        messages: {
          type: "array",
          items: {
            type: "object",
            properties: {
              messageID: { type: "string" },
              kind: { type: "string", enum: ["user", "assistant", "compaction"] },
              text: { type: "string" },
              time: { type: "number" },
            },
            required: ["messageID", "kind", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["status", "messages"],
      additionalProperties: false,
    },
  },
})
