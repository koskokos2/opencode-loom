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

module.exports = { excerpt }
