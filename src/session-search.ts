import type { Plugin } from "@opencode/plugin"
import { porterStem } from "./porter"
import type { SessionTextMatch, SessionTextPreview, SessionTextResult, SessionTextSearch } from "./rpc/session-types"

// Message search reads OpenCode's own full-text index of session history. The index exists only while the
// experimental `sqlite_fts` flag is on, and is reachable only through the `opencode.session.search` tool, so the
// plugin calls that tool's `execute` directly. It reads the index without a permission check, so no helper session is
// needed.

type Context = Plugin.Context

const TOOL = "opencode_session_search"
const READ_TOOL = "opencode_session_read"
// Messages a preview shows around its match: the match and two on either side.
const PREVIEW_MESSAGES = 5
const LIMIT = 20
const MAX_SNIPPETS = 3
// Subagents can start subagents; this many hops up always reaches the main session in practice.
const MAX_DEPTH = 8

type ToolMatch = { messageID?: unknown; type?: unknown; snippet?: unknown; time?: unknown }
type ToolResult = { sessionID?: unknown; matches?: unknown }
type SessionInfo = Awaited<ReturnType<Context["session"]["get"]>>

const outputOf = (result: { output?: unknown; content?: unknown }) => {
  if (result.output !== undefined && typeof result.output !== "string") return result.output
  const text =
    typeof result.output === "string"
      ? result.output
      : Array.isArray(result.content)
        ? result.content.map((part: { text?: string }) => part.text ?? "").join("")
        : ""
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const findTool = async (ctx: Context, id = TOOL) => (await ctx.tool.list()).find((tool) => tool.id === id)

const call = async (tool: NonNullable<Awaited<ReturnType<typeof findTool>>>, input: Record<string, unknown>) =>
  outputOf(
    (await tool.execute(input, {
      sessionID: "ses_loomsearch" as never,
      agent: undefined as never,
      messageID: "msg_loomsearch" as never,
      id: "call_loomsearch" as never,
      signal: new AbortController().signal,
      progress: async () => {},
      // The session search and read tools never call other tools, and a direct call has no host to route one through.
      tool: {
        call: (nested) => {
          throw new Error(`${tool.id} cannot call ${nested} when called directly`)
        },
      },
    })) as never,
  )

// The index's match times are UTC minutes, as "2026-12-07 13:31".
const timeOf = (value: unknown) => {
  if (typeof value !== "string") return undefined
  const ms = Date.parse(`${value.replace(" ", "T")}Z`)
  return Number.isNaN(ms) ? undefined : ms
}

const KINDS = new Set<SessionTextMatch["kind"]>(["user", "assistant", "compaction", "title"])

const hasWord = (text: string) => /[\p{L}\p{N}]/u.test(text)

// Endings the index's stemmer removes or rewrites. An unfinished word may stop partway through one of them.
const ENDINGS = [
  ...["s", "es", "ies", "ed", "ing", "ly", "er", "ers", "est", "y"],
  ...["ion", "ions", "ional", "ation", "ations", "ational", "ative", "ator", "ate", "ated", "ating"],
  ...["ment", "ments", "ement", "ness", "ful", "fulness", "ous", "ousness", "ive", "iveness", "ivity"],
  ...["ize", "ized", "izes", "izing", "ization", "izations", "izer", "alize", "alism", "ism"],
  ...["able", "ible", "ability", "ance", "ence", "ency", "ent", "ently", "ant"],
  ...["al", "ally", "ality", "ity", "ities", "ic", "ical", "icate", "logy", "logies"],
]

/**
 * Words that, searched as prefixes, find every indexed word starting with `word`. The index holds stems, so a prefix
 * that runs past a word's stem finds nothing: "configurati" misses "configuration", stored as "configur". So `word`
 * is also finished with each common ending, and each different stem that brings is searched too, unless a shorter
 * one already covers it. Each is returned as a word the index stems that way. Only ASCII words are stemmed.
 */
export const prefixForms = (word: string) => {
  const lower = word.toLowerCase()
  if (!/^[a-z0-9]+$/.test(lower)) return [word]
  const forms = new Map([[porterStem(lower), lower]])
  for (const ending of ENDINGS)
    for (let typed = 0; typed < ending.length; typed++)
      if (lower.endsWith(ending.slice(0, typed))) {
        const finished = lower + ending.slice(typed)
        const stem = porterStem(finished)
        // Stacked endings can shrink a word to a stem that finds unrelated words: "unef" finished as "uneful" stems to
        // "un". The word as typed still searches its own stem, however short.
        if (stem.length < 3) continue
        if (!forms.has(stem)) forms.set(stem, finished)
      }
  const stems = [...forms.keys()]
  return [...forms]
    .filter(([stem]) => !stems.some((other) => other !== stem && stem.startsWith(other)))
    .map(([, finished]) => finished)
}

/**
 * The words and quoted phrases of a search, as index terms. Each is quoted, so nothing typed reads as index syntax:
 * AND, OR, NOT, `*`, `-` and brackets are plain text. An unclosed quote runs to the end of the text.
 *
 * The last word is still being typed unless a space or quote follows it, so it also matches as a prefix (see
 * {@link prefixForms}), ranking the word as typed first. A one-letter prefix would match nearly every word, so a
 * last word of one letter is left out until the next letter, unless it's all there is.
 */
export const searchTerms = (query: string) => {
  const texts = query
    .split('"')
    .flatMap((part, index) => (index % 2 ? [part] : part.split(/\s+/)))
    .map((text) => text.trim().replace(/\s+/g, " "))
    .filter(hasWord)
  const quoted = (list: string[]) => list.map((text) => `"${text}"`)
  const last = texts.at(-1)
  if (!last || /["\s]$/.test(query)) return quoted(texts)
  const word = last.match(/[\p{L}\p{N}]+/gu)?.at(-1)
  if (!word) return quoted(texts)
  const head = last.slice(0, last.lastIndexOf(word))
  if (word.length > 1) {
    const prefixes = prefixForms(word).map((form) => `"${head}${form}"*`)
    return [...quoted(texts.slice(0, -1)), `("${last}" OR ${prefixes.join(" OR ")})`]
  }
  const kept = hasWord(head) ? [...texts.slice(0, -1), head.trim()] : texts.slice(0, -1)
  return quoted(kept.length > 0 ? kept : texts)
}

export const searchSessionText = async (
  ctx: Context,
  query: string,
  scope: "all" | "project" = "all",
): Promise<SessionTextSearch> => {
  const tool = await findTool(ctx).catch(() => undefined)
  if (!tool) return { status: "unavailable", results: [] }
  const terms = searchTerms(query)
  if (terms.length === 0) return { status: "ok", results: [] }
  const find = async (expression: string) => {
    const found = ((await call(tool, { query: expression, scope, limit: LIMIT })) as { results?: unknown } | undefined)
      ?.results
    return Array.isArray(found) ? (found as ToolResult[]) : []
  }

  const sessions = new Map<string, Promise<SessionInfo | undefined>>()
  const info = (sessionID: string) => {
    let pending = sessions.get(sessionID)
    if (!pending) {
      pending = ctx.session.get({ sessionID }).catch(() => undefined)
      sessions.set(sessionID, pending)
    }
    return pending
  }
  const rootOf = async (sessionID: string) => {
    let current = await info(sessionID)
    for (let depth = 0; current?.parentID && depth < MAX_DEPTH; depth++) {
      const parent = await info(current.parentID)
      if (!parent) break
      current = parent
    }
    return current
  }

  const resolve = (found: ToolResult[]) =>
    Promise.all(
      found.map(async (item) => {
        if (typeof item?.sessionID !== "string") return undefined
        const root = await rootOf(item.sessionID)
        if (!root) return undefined
        const matches = (Array.isArray(item.matches) ? (item.matches as ToolMatch[]) : []).flatMap(
          (match): SessionTextMatch[] => {
            const kind = match.type as SessionTextMatch["kind"]
            if (!KINDS.has(kind) || typeof match.snippet !== "string" || !match.snippet.trim()) return []
            const time = timeOf(match.time)
            return [
              {
                text: match.snippet,
                kind,
                session: item.sessionID as string,
                ...(time !== undefined ? { time } : {}),
                ...(typeof match.messageID === "string" ? { messageID: match.messageID } : {}),
                ...(item.sessionID !== root.id ? { subagent: true } : {}),
              },
            ]
          },
        )
        return { root, matches }
      }),
    ).then((entries) => entries.flatMap((entry) => (entry ? [entry] : [])))

  // The index matches each message (or title) on its own, so a session with every word in one message comes first.
  // Sessions with the words spread over several messages, or with only some, follow, marked `partial`; a session
  // already listed doesn't gain their excerpts. They're only searched for when the first search isn't full: in a long
  // history nearly every search is, and theirs is the slower search, scoring every message with any of the words.
  let exact: Awaited<ReturnType<typeof resolve>>
  let loose: typeof exact = []
  let limited: boolean
  try {
    const every = await find(terms.join(" AND "))
    limited = every.length >= LIMIT
    exact = await resolve(every)
    if (terms.length > 1 && !limited) {
      const roots = new Set(exact.map((entry) => entry.root.id))
      loose = (await resolve(await find(terms.join(" OR ")))).filter((entry) => !roots.has(entry.root.id))
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // OpenCode reports this when its SQLite can't create the full-text table, so turning the flag on doesn't help.
    if (/index is unavailable/i.test(message)) return { status: "unsupported", results: [] }
    return { status: "error", message, results: [] }
  }

  // Results arrive best match first; a subagent's matches join its main session's entry, keeping the rank of the
  // first match.
  const byRoot = new Map<string, SessionTextResult>()
  for (const [entries, partial] of [
    [exact, false],
    [loose, true],
  ] as const) {
    for (const { root, matches } of entries) {
      const existing = byRoot.get(root.id)
      if (existing) {
        existing.matches.push(...matches)
        continue
      }
      byRoot.set(root.id, {
        sessionID: root.id,
        title: root.title || "",
        directory: root.location.directory,
        updated: root.time.updated,
        archived: root.time.archived !== undefined,
        fork: root.fork !== undefined,
        matches: [...matches],
        ...(partial ? { partial: true } : {}),
      })
    }
  }

  // A fork starts as a copy of its parent, so its early excerpts repeat ones already listed. Originals keep theirs;
  // a fork keeps only what it added, and drops out when that is nothing.
  const results = [...byRoot.values()]
  const seen = new Set<string>()
  const excerpts = (result: SessionTextResult) => result.matches.filter((match) => match.kind !== "title")
  for (const result of results) if (!result.fork) for (const match of excerpts(result)) seen.add(match.text)
  const kept = results.flatMap((result) => {
    const own = excerpts(result).filter((match) => {
      if (!result.fork) return true
      if (seen.has(match.text)) return false
      seen.add(match.text)
      return true
    })
    const unique = own.filter((match, index) => own.findIndex((other) => other.text === match.text) === index)
    if (unique.length > 0) return [{ ...result, matches: unique.slice(0, MAX_SNIPPETS) }]
    if (result.fork && excerpts(result).length > 0) return []
    const title = result.matches.find((match) => match.kind === "title")
    return title ? [{ ...result, matches: [title] }] : []
  })
  return { status: "ok", results: kept, ...(limited ? { limited: true } : {}) }
}

type ReadMessage = { messageID?: unknown; type?: unknown; time?: unknown; text?: unknown }
// What a preview shows of each message type: a shell command you ran reads as yours; text a plugin or the system
// injected, and loaded skills, are left out.
const PREVIEW_KINDS: Partial<Record<string, SessionTextPreview["messages"][number]["kind"]>> = {
  user: "user",
  shell: "user",
  assistant: "assistant",
  compaction: "compaction",
}

/** The messages around `messageID`, for previewing a match without opening its session. */
export const readSessionText = async (
  ctx: Context,
  sessionID: string,
  messageID: string,
): Promise<SessionTextPreview> => {
  const tool = await findTool(ctx, READ_TOOL).catch(() => undefined)
  if (!tool) return { status: "unavailable", messages: [] }
  try {
    const output = await call(tool, { sessionID, messageID, direction: "around", limit: PREVIEW_MESSAGES })
    const found = (output as { messages?: unknown } | undefined)?.messages
    if (!Array.isArray(found)) return { status: "ok", messages: [] }
    const messages = (found as ReadMessage[]).flatMap((message): SessionTextPreview["messages"] => {
      const kind = PREVIEW_KINDS[String(message.type)]
      const text = typeof message.text === "string" ? message.text.trim() : ""
      if (!kind || typeof message.messageID !== "string" || !text) return []
      const time = timeOf(message.time)
      return [{ messageID: message.messageID, kind, text, ...(time !== undefined ? { time } : {}) }]
    })
    return { status: "ok", messages }
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : String(error), messages: [] }
  }
}
