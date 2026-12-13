/** One excerpt of a history search match: who said it and when, or `title` when only the session's title matched. */
export type SessionTextMatch = {
  text: string
  kind: "user" | "assistant" | "compaction" | "title"
  time?: number
  /** The session the text is in: the result's own, or one of its subagents' (`subagent`). */
  session?: string
  messageID?: string
  subagent?: boolean
}

/** Messages around a match, read from the session's history. */
export type SessionTextPreview = {
  status: "ok" | "unavailable" | "error"
  message?: string
  messages: { messageID: string; kind: "user" | "assistant" | "compaction"; text: string; time?: number }[]
}

/** A session whose text matched a history search; matches in its subagents count as its own. */
export type SessionTextResult = {
  sessionID: string
  title: string
  directory: string
  updated: number
  archived: boolean
  fork: boolean
  /** Up to three excerpts; a fork lists only what it added after splitting off. */
  matches: SessionTextMatch[]
  /** No one message (or the title) has every word of the search; listed after the sessions where one does. */
  partial?: boolean
}

/**
 * `unavailable`: OpenCode's full-text index is off, which its experimental `sqlite_fts` flag turns on. `unsupported`:
 * this OpenCode's SQLite can't build the index. `limited`: as many sessions had every word in one message as the
 * search lists at most.
 */
export type SessionTextSearch = {
  status: "ok" | "unavailable" | "unsupported" | "error"
  message?: string
  limited?: boolean
  results: SessionTextResult[]
}
