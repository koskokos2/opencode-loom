import type { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { decode } from "./decode"

type ToolInfo = Awaited<ReturnType<Plugin.Context["tool"]["list"]>>[number]

// The host's own ID types, branded as it brands them.
const SessionID = Schema.String.pipe(Schema.brand("SessionID"))
const MessageID = Schema.String.pipe(Schema.brand("Session.Message.ID"))
const CallID = Schema.String.pipe(Schema.brand("Tool.CallID"))
const TextParts = Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))

const outputOf = (result: { output?: unknown; content?: unknown }): unknown => {
  if (result.output !== undefined && typeof result.output !== "string") return result.output
  const text =
    typeof result.output === "string"
      ? result.output
      : (decode(TextParts, result.content)
          ?.map((part) => part.text ?? "")
          .join("") ?? "")
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * Runs a registered tool's `execute` directly, outside any turn, and returns its output read as JSON: the structured
 * output, or the text parsed; undefined when the text isn't JSON. The call's permission check runs against `ids.session`
 * with that session's own agent. The tool can't call other tools, since a direct call has no host to route one through.
 * With `timeoutMs`, the call is aborted and rejects once that time passes, even if the tool ignores the abort.
 */
export const runTool = async (
  tool: { id: string; execute: ToolInfo["execute"] },
  input: Record<string, unknown>,
  ids: { session: string; message: string; call: string },
  timeoutMs?: number,
): Promise<unknown> => {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const running = tool.execute(input, {
      sessionID: SessionID.make(ids.session),
      // Left unset so the permission check uses the session's own agent.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the context type requires an agent
      agent: undefined as never,
      messageID: MessageID.make(ids.message),
      id: CallID.make(ids.call),
      signal: controller.signal,
      progress: async () => {},
      tool: {
        call: (nested) => {
          throw new Error(`${tool.id} cannot call ${nested} when called directly`)
        },
      },
    })
    if (timeoutMs === undefined) return outputOf(await running)
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`${tool.id} timed out after ${Math.round(timeoutMs / 1000)}s`)
        controller.abort(error)
        reject(error)
      }, timeoutMs)
    })
    return outputOf(await Promise.race([running, expired]))
  } finally {
    clearTimeout(timer)
  }
}
