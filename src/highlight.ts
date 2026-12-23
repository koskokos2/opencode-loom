import { codeToTokens, isSupportedLanguage, type Theme, type ThemedToken } from "@pierre/highlights"
import type { BlendOp } from "./diff/inline"

// The app's own Highlights theme, so code here takes the same colours as OpenCode's diff view and follows the active
// app theme: each value names an app CSS variable without its `--`.
const APP_THEME: Theme = {
  name: "OpenCode",
  appearance: "dark",
  cssVariables: { prefix: "--" },
  style: {
    syntax: {
      attribute: "syntax-property",
      boolean: "syntax-constant",
      comment: "syntax-comment",
      constant: "syntax-constant",
      constructor: "syntax-type",
      "diff.minus": "syntax-diff-delete",
      "diff.plus": "syntax-diff-add",
      enum: "syntax-type",
      function: "syntax-primitive",
      keyword: "syntax-keyword",
      "keyword.operator": "syntax-operator",
      label: "syntax-constant",
      link_text: "syntax-info",
      link_uri: "syntax-keyword",
      namespace: "syntax-constant",
      number: "syntax-constant",
      operator: "syntax-operator",
      preproc: "syntax-keyword",
      primary: "syntax-info",
      property: "syntax-variable",
      punctuation: "syntax-punctuation",
      "punctuation.special": "syntax-keyword",
      selector: "syntax-keyword",
      "selector.class": "syntax-property",
      "selector.id": "syntax-primitive",
      "selector.pseudo": "syntax-operator",
      string: "syntax-string",
      "string.escape": "syntax-constant",
      "string.regex": "syntax-regexp",
      "string.special": "syntax-constant",
      tag: "syntax-keyword",
      "tag.component.jsx": "syntax-type",
      "text.literal": "syntax-string",
      title: { color: "syntax-keyword", font_weight: 700 },
      type: "syntax-type",
      variable: "syntax-variable",
      variant: "syntax-constant",
      "variable.special": "syntax-constant",
    },
  },
}

// Names that say what a file holds where its extension does not.
const BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  "cmakelists.txt": "cmake",
}

const BY_EXTENSION: Record<string, string> = { pyi: "python" }

// Above these limits highlighting stalls the UI thread (especially on minified bundles), so render plain text instead.
export const MAX_HIGHLIGHT_LINES = 5_000
export const MAX_HIGHLIGHT_CHARS = 250_000
const MAX_LINE_LENGTH = 2_000

/** The highlighter language of a file, from its name or extension; undefined when it has none. */
export function languageOf(path: string) {
  const name = path.split("/").pop()?.toLowerCase() ?? ""
  if (BY_NAME[name]) return BY_NAME[name]
  // A name without a dot has no extension: a script called `go` or `r` is not Go or R.
  const dot = name.lastIndexOf(".")
  if (dot < 0) return undefined
  const extension = name.slice(dot + 1)
  if (BY_EXTENSION[extension]) return BY_EXTENSION[extension]
  return extension && isSupportedLanguage(extension) ? extension : undefined
}

export function shouldSkipHighlight(lines: readonly string[]): boolean {
  if (lines.length > MAX_HIGHLIGHT_LINES) return true
  let total = 0
  for (const line of lines) {
    if (line.length > MAX_LINE_LENGTH) return true
    total += line.length
    if (total > MAX_HIGHLIGHT_CHARS) return true
  }
  return false
}

const tokenHtml = (token: ThemedToken) => {
  const text = escapeHtml(token.content)
  const style = [
    token.color ? `color:${token.color}` : "",
    token.fontStyle && token.fontStyle & 1 ? "font-style:italic" : "",
    token.fontStyle && token.fontStyle & 2 ? "font-weight:700" : "",
  ]
    .filter(Boolean)
    .join(";")
  return style ? `<span style="${style}">${text}</span>` : text
}

export const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** HTML for each line of `lines`, highlighted as one text so multi-line tokens stay correct; escaped text when unknown or oversized. */
export function highlightLines(lines: readonly string[], language: string | undefined): string[] {
  if (!language || lines.length === 0 || shouldSkipHighlight(lines)) return lines.map(escapeHtml)
  try {
    const { tokens } = codeToTokens(lines.join("\n"), { lang: language, theme: APP_THEME })
    return lines.map((line, index) => (tokens[index] ? tokens[index].map(tokenHtml).join("") : escapeHtml(line)))
  } catch {
    return lines.map(escapeHtml)
  }
}

const HTML_TOKEN = /<[^>]+>|&(?:#\d+|#x[\da-fA-F]+|[a-zA-Z]+);|[^<&]/g

/** Wraps leading 2-space or tab indent steps in `<span class="wcp-ig">` without changing copied text. */
export function addIndentGuides(html: string, text: string): string {
  let lead = 0
  while (lead < text.length && (text[lead] === " " || text[lead] === "\t")) lead++
  if (lead < 2 && text[0] !== "\t") return html
  const tokens = html.match(HTML_TOKEN) ?? []
  let out = ""
  let pos = 0
  let spaceBuf = ""
  const flushSpaces = () => {
    if (!spaceBuf) return
    out += spaceBuf
    spaceBuf = ""
  }
  for (const token of tokens) {
    if (pos >= lead) {
      flushSpaces()
      out += token
      continue
    }
    if (token.startsWith("<")) {
      flushSpaces()
      out += token
      continue
    }
    if (token === "\t") {
      flushSpaces()
      out += '<span class="wcp-ig">\t</span>'
    } else if (token === " ") {
      spaceBuf += " "
      if (spaceBuf.length === 2) {
        out += '<span class="wcp-ig">  </span>'
        spaceBuf = ""
      }
    } else {
      flushSpaces()
      out += token
    }
    pos++
  }
  flushSpaces()
  return out
}

const wrapWsToken = (token: string) =>
  token === " " ? '<span class="wcp-ws-sp"> </span>' : token === "\t" ? '<span class="wcp-ws-tab">\t</span>' : token

/** Wraps plain-text character ranges in `<mark>` while keeping existing syntax `<span>` tags balanced. */
export function markHtmlRanges(
  html: string,
  ranges: readonly (readonly [number, number])[],
  className: string,
  plainText?: string,
): string {
  if (ranges.length === 0 || !html) return html
  const openTag = `<mark class="${className}">`
  const wsRange = ranges.map(([s, e]) => (plainText ? plainText.slice(s, e).trim().length === 0 : false))
  let out = ""
  let pos = 0
  let rangeIndex = 0
  let inMark = false
  const tokens = html.match(HTML_TOKEN) ?? []
  for (const token of tokens) {
    if (token.startsWith("<")) {
      if (inMark) {
        out += "</mark>"
        inMark = false
      }
      out += token
      continue
    }
    while (rangeIndex < ranges.length && pos >= ranges[rangeIndex][1]) rangeIndex++
    const want = rangeIndex < ranges.length && pos >= ranges[rangeIndex][0] && pos < ranges[rangeIndex][1]
    if (want && !inMark) {
      out += openTag
      inMark = true
    } else if (!want && inMark) {
      out += "</mark>"
      inMark = false
    }
    out += want && wsRange[rangeIndex] ? wrapWsToken(token) : token
    pos++
  }
  if (inMark) out += "</mark>"
  return out
}

/** Extracts a span-balanced slice of highlighted HTML covering plain-text offsets `[start, end)`. */
const sliceHtmlRange = (html: string, start: number, end: number): string => {
  if (start >= end || !html) return ""
  const open: string[] = []
  let out = ""
  let pos = 0
  let started = false
  for (const token of html.match(HTML_TOKEN) ?? []) {
    if (token.startsWith("<span")) {
      open.push(token)
      if (started) out += token
      continue
    }
    if (token === "</span>") {
      open.pop()
      if (started) out += token
      continue
    }
    if (token.startsWith("<")) continue
    if (pos >= start && pos < end) {
      if (!started) {
        out += open.join("")
        started = true
      }
      out += token
    }
    pos++
    if (pos >= end) break
  }
  if (started && open.length > 0) out += "</span>".repeat(open.length)
  return out
}

/** Combines syntax-highlighted old and new lines into a single blended HTML line using token edit ops. */
export function blendHtmlPair(
  oldHtml: string,
  newHtml: string,
  oldText: string,
  newText: string,
  ops: readonly BlendOp[],
): string {
  let out = ""
  for (const op of ops) {
    if (op.kind === "eq") {
      out += sliceHtmlRange(newHtml, op.start, op.end)
    } else if (op.kind === "del") {
      const raw = oldText.slice(op.start, op.end)
      const content =
        raw.trim().length === 0 ? Array.from(raw).map(wrapWsToken).join("") : sliceHtmlRange(oldHtml, op.start, op.end)
      out += `<del class="wcp-wd-del wcp-wd-strike">${content}</del>`
    } else {
      const raw = newText.slice(op.start, op.end)
      const content =
        raw.trim().length === 0 ? Array.from(raw).map(wrapWsToken).join("") : sliceHtmlRange(newHtml, op.start, op.end)
      out += `<mark class="wcp-wd-add">${content}</mark>`
    }
  }
  return addIndentGuides(out, newText)
}

export function plainBlendedLine(oldText: string, newText: string, ops: readonly BlendOp[]): string {
  return blendHtmlPair(escapeHtml(oldText), escapeHtml(newText), oldText, newText, ops)
}

/** Escapes a single diff line and applies optional intra-line word diff marks + indent guides without highlighting. */
export function plainDiffLine(
  line: { kind: "context" | "add" | "del"; text: string },
  ranges: readonly (readonly [number, number])[] | undefined,
): string {
  const escaped = escapeHtml(line.text)
  const marked =
    ranges && ranges.length > 0
      ? markHtmlRanges(escaped, ranges, line.kind === "del" ? "wcp-wd-del" : "wcp-wd-add", line.text)
      : escaped
  return addIndentGuides(marked, line.text)
}

/**
 * Highlights a contiguous slice `[from, to)` of a diff, splitting old/new sides so each side tokenizes cleanly. Lines
 * that aren't `wanted` are only read, for the comments and strings they leave open.
 */
export function highlightDiffSlice(
  all: readonly { kind: "context" | "add" | "del"; text: string }[],
  from: number,
  to: number,
  language: string | undefined,
  inline: ReadonlyMap<number, readonly (readonly [number, number])[]>,
  blended?: ReadonlyMap<number, { delIndex: number; addIndex: number; ops: readonly BlendOp[] }>,
  wanted: (index: number) => boolean = () => true,
): { lines: Map<number, string>; blended: Map<number, string> } {
  const result = new Map<number, string>()
  const blendedResult = new Map<number, string>()
  if (from >= to) return { lines: result, blended: blendedResult }
  const oldTexts: string[] = []
  const newTexts: string[] = []
  for (let i = from; i < to; i++) {
    const line = all[i]
    if (line.kind !== "add") oldTexts.push(line.text)
    if (line.kind !== "del") newTexts.push(line.text)
  }
  const oldHtml = highlightLines(oldTexts, language)
  const newHtml = highlightLines(newTexts, language)
  const rawByIndex = new Map<number, string>()
  let oldIndex = 0
  let newIndex = 0
  for (let i = from; i < to; i++) {
    const line = all[i]
    let raw: string
    if (line.kind === "del") raw = oldHtml[oldIndex++] ?? ""
    else {
      raw = newHtml[newIndex++] ?? ""
      if (line.kind === "context") oldIndex++
    }
    if (!wanted(i)) continue
    rawByIndex.set(i, raw)
    const ranges = inline.get(i)
    const marked = ranges
      ? markHtmlRanges(raw, ranges, line.kind === "del" ? "wcp-wd-del" : "wcp-wd-add", line.text)
      : raw
    result.set(i, addIndentGuides(marked, line.text))
  }
  if (blended) {
    for (let i = from; i < to; i++) {
      const pair = blended.get(i)
      if (!pair) continue
      const oRaw = rawByIndex.get(pair.delIndex)
      const nRaw = rawByIndex.get(pair.addIndex)
      if (oRaw !== undefined && nRaw !== undefined) {
        blendedResult.set(
          pair.delIndex,
          blendHtmlPair(oRaw, nRaw, all[pair.delIndex].text, all[pair.addIndex].text, pair.ops),
        )
      }
    }
  }
  return { lines: result, blended: blendedResult }
}
