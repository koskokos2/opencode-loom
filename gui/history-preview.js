// Keep a late match visible when the surrounding messages are very long.
// Slice on code point boundaries so neither edge splits an emoji.
/** @param {string} text @param {string} query @param {number} size */
function excerpt(text, query, size) {
  if (text.length <= size) return text
  const words = query
    .toLowerCase()
    .split(/[\s"]+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const lower = text.toLowerCase()
  let at = 0
  for (const word of words) {
    const index = lower.indexOf(word)
    if (index < 0) continue
    at = index
    break
  }
  let start = Math.max(0, Math.min(at - Math.floor(size / 3), text.length - size))
  let end = start + size
  if (start && lowSurrogate(text.charCodeAt(start))) start--
  if (end < text.length && lowSurrogate(text.charCodeAt(end))) end++
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "")
}

/** @param {number} code */
function lowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

// Drops the common Markdown markers, so an agent's reply reads as text.
/** @param {string} markdown */
function plainText(markdown) {
  const text = markdown
    .replace(/^\s*```[^\n]*$/gm, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    // Excerpts are cut mid-text, so a marker can lose its partner at the edge.
    .replace(/\*\*|`/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text || markdown
}

// Runs of anything but spaces, punctuation and surrogate pairs such as emoji.
const WORDS =
  /[^\s\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u00a9\u00ab-\u00b4\u00b6-\u00b9\u00bb-\u00bf\u2000-\u206f\u3000-\u303f\ud800-\udfff]+/g
const MAX_TERMS = 32
const MAX_MARKS = 200

// The index matches whole words, their other forms ("deploy" finds "deployed")
// and the last word as a prefix, so a term is marked at the start of a word.
// A one-letter term isn't searched as a prefix and marks only a whole word.
/** @param {string} text @param {string} query @returns {UiRichItem[]} */
function markTerms(text, query) {
  const terms = Array.from(new Set(query.toLowerCase().match(WORDS)))
    .slice(0, MAX_TERMS)
    .sort((a, b) => b.length - a.length)
  /** @type {UiRichItem[]} */
  const parts = []
  let end = 0
  let marks = 0
  for (const { 0: word, index } of terms.length ? text.matchAll(WORDS) : []) {
    const term = terms.find((t) => (t.length > 1 ? word.slice(0, t.length) : word).toLowerCase() === t)
    if (!term) continue
    if (index > end) parts.push(text.slice(end, index))
    end = index + term.length
    parts.push({ text: text.slice(index, end), weight: "semibold", color: "text-strong" })
    if (++marks === MAX_MARKS) break
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

module.exports = { excerpt, plainText, markTerms }
