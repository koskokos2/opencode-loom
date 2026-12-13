import { installQuickAction, quickActionStatus, readClipboard } from "../quick-action"
import { readSessionText, searchSessionText } from "../session-search"
import type { LoomHandlers, Server } from "./context"

/**
 * The Loom RPC's methods that aren't about git, GitHub or Linear: the quick action, clipboard, text polish and session
 * search.
 */
export const appHandlers = ({ ctx }: Server) =>
  ({
    quickActionStatus: () => quickActionStatus(),

    installQuickAction: () => installQuickAction(),

    readClipboard: () => readClipboard(),

    polishText: async (input, context) => {
      const { text, kind, instructions } = input as { text: string; kind: string; instructions: string }
      const prompt = [
        instructions,
        kind === "commit" ? "Keep the commit subject and body structure. Aim for a subject under 72 characters." : "",
        "Edit only the supplied text, which may be a fragment. Return only the edited text, without a wrapper.",
        `Text to edit (JSON string): ${JSON.stringify(text)}`,
      ].join("\n")
      const result = await ctx.experimental.generate.text({ prompt }, { signal: context.signal })
      if (!result.text.trim()) throw new Error("Model returned no text.")
      return result.text
    },

    sessionTextSearch: (input) => {
      const { query, scope } = input as { query: string; scope?: "all" | "project" }
      return searchSessionText(ctx, query, scope === "project" ? "project" : "all")
    },

    sessionTextRead: (input) => {
      const { sessionID, messageID } = input as { sessionID: string; messageID: string }
      return readSessionText(ctx, sessionID, messageID)
    },
  }) satisfies Partial<LoomHandlers>
