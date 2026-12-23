// GitHub renders some comment Markdown its own way: suggestion blocks, alerts and references such as #123.
// These helpers find them in the source.

export type MarkdownPart = { kind: "markdown"; text: string } | { kind: "suggestion"; lines: string[] }

// After its opening backticks, a fence has no more on that line: "```npm i```" is code within a paragraph.
const FENCE_OPEN = /^ {0,3}(`{3,}(?!.*`)|~{3,})[ \t]*(\S*)/

/** The comment split around its ```suggestion blocks, in order; other fenced code stays in the Markdown parts. */
export function splitSuggestions(markdown: string): MarkdownPart[] {
  const parts: MarkdownPart[] = []
  let text: string[] = []
  let suggestion: string[] | undefined
  let fence: string | undefined
  const flush = () => {
    if (text.some((line) => line.trim())) parts.push({ kind: "markdown", text: text.join("\n") })
    text = []
  }
  for (const raw of markdown.split("\n")) {
    const line = raw.replace(/\r$/, "")
    const opened = FENCE_OPEN.exec(line)
    if (fence) {
      const closes = opened && !opened[2] && opened[1][0] === fence[0] && opened[1].length >= fence.length
      if (closes) {
        fence = undefined
        if (suggestion) {
          parts.push({ kind: "suggestion", lines: suggestion })
          suggestion = undefined
          continue
        }
      } else if (suggestion) {
        suggestion.push(line)
        continue
      }
      text.push(raw)
      continue
    }
    if (opened) {
      fence = opened[1]
      if (opened[2]?.toLowerCase() === "suggestion") {
        flush()
        suggestion = []
        continue
      }
    }
    text.push(raw)
  }
  // An unclosed suggestion runs to the end, as GitHub renders it.
  if (suggestion) parts.push({ kind: "suggestion", lines: suggestion })
  flush()
  return parts
}

export const suggestionsOf = (markdown: string) =>
  splitSuggestions(markdown).flatMap((part) => (part.kind === "suggestion" ? [part.lines] : []))

export type HunkLine = { kind: "ctx" | "add" | "del"; num?: number; text: string }

/** Every line of a GitHub diff hunk, numbered on its side: old numbers for removed lines, new numbers otherwise. */
export function hunkLines(hunk: string): HunkLine[] {
  const out: HunkLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of hunk.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[2])
      inHunk = true
      continue
    }
    if (!inHunk || raw.startsWith("\\")) continue
    if (raw.startsWith("+")) out.push({ kind: "add", num: newLine++, text: raw.slice(1) })
    else if (raw.startsWith("-")) out.push({ kind: "del", num: oldLine++, text: raw.slice(1) })
    else if (raw.startsWith(" ")) {
      oldLine++
      out.push({ kind: "ctx", num: newLine++, text: raw.slice(1) })
    }
  }
  return out
}

/** Lines `start`–`end` of the hunk's new side, or undefined when the hunk doesn't hold all of them. */
export function hunkRange(hunk: string, start: number, end: number): string[] | undefined {
  const lines = hunkLines(hunk).filter(
    (line) => line.kind !== "del" && line.num !== undefined && line.num >= start && line.num <= end,
  )
  if (lines.length !== end - start + 1) return undefined
  return lines.map((line) => line.text.replace(/\r$/, ""))
}

export const ALERT_KINDS = ["note", "tip", "important", "warning", "caution"] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
const ALERT_MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i

/** The alert kind a blockquote's first paragraph opens with, and how many characters the marker takes. */
export function alertMarker(text: string): { kind: AlertKind; length: number } | undefined {
  const match = ALERT_MARKER.exec(text)
  const kind = match?.[1].toLowerCase()
  const known = ALERT_KINDS.find((alert) => alert === kind)
  return match && known ? { kind: known, length: match[0].length } : undefined
}

export type GithubRef = { start: number; end: number; text: string; url: string }

// `owner/repo#123` or `#123`; `@user` or `@org/team`; a commit hash of 7–12 characters or a full 40. Hashes need a
// letter and a digit, so plain numbers and words such as "deadbeef" stay text, and 32-character IDs aren't hashes.
const REF =
  /(?<![\w/.#-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+)?#(\d+)\b|@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?:\/([\w-]+))?(?![\w@-])|([0-9a-f]{40}|[0-9a-f]{7,12})(?![\w-]))/g

/** GitHub's automatic links in a run of plain text, for a comment on `repo`. */
export function githubRefs(text: string, repo: string): GithubRef[] {
  const refs: GithubRef[] = []
  for (const match of text.matchAll(REF)) {
    const [whole] = match
    // A group that took no part in the match is undefined.
    const groups: (string | undefined)[] = match.slice(1)
    const [otherRepo, issue, login, team, sha] = groups
    const start = match.index
    let url: string | undefined
    if (issue) url = `https://github.com/${otherRepo ?? repo}/issues/${issue}`
    else if (login) {
      // `@org/team` links only for the repo's own organization, so a package scope such as `@types/node` doesn't.
      if (team && login.toLowerCase() !== repo.split("/")[0].toLowerCase()) {
        refs.push({
          start,
          end: start + 1 + login.length,
          text: `@${login}`,
          url: `https://github.com/${login}`,
        })
        continue
      }
      url = team ? `https://github.com/orgs/${login}/teams/${team}` : `https://github.com/${login}`
    } else if (sha && /\d/.test(sha) && /[a-f]/.test(sha)) url = `https://github.com/${repo}/commit/${sha}`
    if (url) refs.push({ start, end: start + whole.length, text: whole, url })
  }
  return refs
}
