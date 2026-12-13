const BOT_CLAMP_CHARS = 220
const BOT_CLAMP_LINES = 4

export const isLongBotComment = (body: string) =>
  body.length > BOT_CLAMP_CHARS || body.split("\n").length > BOT_CLAMP_LINES

// GitHub's own alert blocks and warning emoji mark a comment as a warning from anyone. For bots, warning words do too,
// but only on the first visible line: bots lead with their verdict, and the rest is often quoted tickets or logs.
const ALERT_BLOCK = /^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT)\]/im
const WARNING_EMOJI = /⚠|🚨|❌|⛔|🔴/u
const BOT_WARNING_WORDS =
  /\b(fail(ed|ure|ing|s)?|vulnerab\w*|security|breaking|critical|high severity|leak(s|ed|ing)?|exposed|secret)\b/i
export const warningKind = (body: string, isBot: boolean): "alert" | "keyword" | undefined =>
  ALERT_BLOCK.test(body) || WARNING_EMOJI.test(body)
    ? "alert"
    : isBot && BOT_WARNING_WORDS.test(botFirstLine(body))
      ? "keyword"
      : undefined

// A closed <details> renders as just its summary, so the preview must not lift a line from inside one.
export const collapseClosedDetails = (text: string) => {
  let previous
  do {
    previous = text
    text = text.replace(
      /<details(?![^>]*\bopen\b)[^>]*>((?:(?!<details\b)[\s\S])*?)<\/details>/gi,
      (_, inner: string) => {
        const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(inner)?.[1].trim()
        return summary ? `\n${summary}\n` : "\n"
      },
    )
  } while (text !== previous)
  return text
}

// The first meaningful line of a bot comment, with markup-only lines skipped and closed <details> reduced to summaries.
const botFirstLine = (body: string) =>
  collapseClosedDetails(body.replace(/<!--[\s\S]*?-->/g, ""))
    .split("\n")
    .find(
      (line) => line.trim() && !/^\s*<\/?(details|summary|div|p|br|img|picture|source|hr|table|tr|td)\b/i.test(line),
    )
    ?.trim() ?? ""

// The first meaningful line of a bot comment followed by every GitHub alert block in it.
export const botPreview = (body: string) => {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split("\n")
  const first = botFirstLine(body)
  const alerts: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*>\s*\[!(WARNING|CAUTION|IMPORTANT|NOTE|TIP)\]/i.test(lines[i])) continue
    const block = [lines[i]]
    while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) block.push(lines[++i])
    alerts.push(block.join("\n"))
  }
  return [first, ...alerts].filter(Boolean).join("\n\n")
}

// Roughly the text a reader sees: no comments, tags, images or link targets. Bots often end with markup that renders
// as little or nothing (hidden IDs, badge images, "Fix in…" buttons), which shouldn't count as more to show.
export const visibleText = (markdown: string) =>
  markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[#>*_`|~-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
// Folding is only worth it when it hides a real amount of text.
export const FOLD_MIN_HIDDEN_CHARS = 80

export const stripHtmlComments = (markdown: string) => markdown.replace(/<!--[\s\S]*?-->/g, "")
export const openAllDetails = (markdown: string) => markdown.replace(/<details\b(?![^>]*\bopen\b)/gi, "<details open")
// Source lines with readable text; wrapping, tables and code blocks make this approximate.
export const textLineCount = (markdown: string) =>
  stripHtmlComments(markdown)
    .split("\n")
    .filter((line) => visibleText(line)).length
