import type { StripKind } from "../session-types"

export type SearchFields = {
  title: string
  detail?: string
  repo?: string
  branch?: string
  session?: StripKind
  changes?: number
  unpushed?: number
  number?: number
  failed?: boolean
  ready?: boolean
  people?: string[]
}

export function paletteQuery(raw: string) {
  const input = raw.trim()
  const commands = input.startsWith(">")
  const terms = (commands ? input.slice(1) : input).trim().split(/\s+/).filter(Boolean)
  const words: string[] = []
  const filters: ((item: SearchFields) => boolean)[] = []
  const contains = (text: string | undefined, needle: string) => !!text?.toLowerCase().includes(needle)
  for (const term of terms) {
    const token = term.toLowerCase()
    const value = token.slice(token.indexOf(":") + 1)
    if (/^is:(waiting|running|unread)$/.test(token)) filters.push((row) => row.session === value)
    else if (/^repo:.+/.test(token)) filters.push((row) => contains(row.repo, value))
    else if (/^branch:.+/.test(token)) filters.push((row) => contains(row.branch, value))
    else if (token === "pr:failed") filters.push((row) => !!row.failed)
    else if (token === "pr:ready") filters.push((row) => !!row.ready)
    else if (token === "has:changes") filters.push((row) => !!row.changes)
    else if (token === "has:unpushed") filters.push((row) => !!row.unpushed)
    else if (/^#\d+$/.test(token)) filters.push((row) => row.number === Number(token.slice(1)))
    else if (/^@.+/.test(token)) filters.push((row) => !!row.people?.some((name) => contains(name, token.slice(1))))
    else words.push(token)
  }
  return {
    commands,
    sprint: !commands && !terms.some((term) => /^(is:|has:)/i.test(term)),
    // A trailing space asks the full-text index for a whole word.
    history: !commands && !filters.length && input ? raw.trimStart() : "",
    matches: (item: SearchFields) => {
      if (!filters.every((f) => f(item))) return false
      const text = [item.title, item.detail, item.repo, item.branch, ...(item.people ?? [])].join(" ").toLowerCase()
      return words.every((word) => text.includes(word))
    },
  }
}
