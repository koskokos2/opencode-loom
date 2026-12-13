import { searchSessionText } from "../../support/seams"

/** The plugin context the session-search functions take. */
export type SearchContext = Parameters<typeof searchSessionText>[0]

export type SessionInfo = {
  id: string
  title?: string
  parentID?: string
  location: { directory: string }
  time: { created: number; updated: number; archived?: number }
  fork?: { sessionID: string }
}

export const session = (
  id: string,
  fields: {
    title?: string
    parentID?: string
    directory?: string
    updated?: number
    archived?: number
    fork?: string
  } = {},
): SessionInfo => ({
  id,
  ...(fields.title === undefined ? { title: `Session ${id}` } : fields.title ? { title: fields.title } : {}),
  ...(fields.parentID ? { parentID: fields.parentID } : {}),
  location: { directory: fields.directory ?? "/work/acme-web" },
  time: {
    created: 1_000,
    updated: fields.updated ?? 2_000,
    ...(fields.archived !== undefined ? { archived: fields.archived } : {}),
  },
  ...(fields.fork ? { fork: { sessionID: fields.fork } } : {}),
})

/** One match as OpenCode's session-search tool reports it. */
export const hit = (
  text: string,
  fields: { type?: string; messageID?: unknown; time?: unknown } = {},
): Record<string, unknown> => ({
  messageID: "messageID" in fields ? fields.messageID : `msg_${text.replace(/\W+/g, "_")}`,
  type: fields.type ?? "user",
  snippet: text,
  time: "time" in fields ? fields.time : "2026-12-07 13:31",
})

export const MATCH_TIME = Date.UTC(2026, 11, 7, 13, 31)

type Handler = (input: Record<string, unknown>) => unknown

/**
 * A host with OpenCode's session-search and session-read tools. A handler's value is the tool's JSON output; throwing
 * makes the tool fail. `format` picks how the tools return their JSON.
 */
export function searchHost(
  options: {
    search?: Handler | null
    read?: Handler | null
    sessions?: SessionInfo[]
    format?: "output" | "content" | "object" | "garbage" | "empty"
  } = {},
) {
  const calls = {
    search: [] as Record<string, unknown>[],
    read: [] as Record<string, unknown>[],
    contexts: [] as Record<string, unknown>[],
    get: [] as string[],
  }
  const sessions = new Map((options.sessions ?? []).map((info) => [info.id, info]))
  const reply = (value: unknown) => {
    if (options.format === "object") return { output: value }
    if (options.format === "garbage") return { output: "<html>" }
    if (options.format === "empty") return {}
    const text = JSON.stringify(value)
    if (options.format === "content") return { content: [{ text: text.slice(0, 3) }, { text: text.slice(3) }, {}] }
    return { output: text }
  }
  const tool = (id: string, handler: Handler, log: Record<string, unknown>[]) => ({
    id,
    execute: async (input: Record<string, unknown>, context: Record<string, unknown>) => {
      log.push(input)
      calls.contexts.push(context)
      return reply(handler(input))
    },
  })
  const tools = [
    { id: "opencode_session_list", execute: async () => ({ output: "[]" }) },
    ...(options.search === null
      ? []
      : [tool("opencode_session_search", options.search ?? (() => ({ results: [] })), calls.search)]),
    ...(options.read === null
      ? []
      : [tool("opencode_session_read", options.read ?? (() => ({ messages: [] })), calls.read)]),
  ]
  const toolList = async () => tools
  const getSession = async ({ sessionID }: { sessionID: string }) => {
    calls.get.push(sessionID)
    const found = sessions.get(sessionID)
    if (!found) throw new Error("Session not found")
    return found
  }
  const ctx = { tool: { list: toolList }, session: { get: getSession } } as unknown as SearchContext
  return { ctx, calls, toolList, getSession }
}
