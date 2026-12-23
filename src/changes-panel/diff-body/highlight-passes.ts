import type { DiffLine } from "../../diff/parse"
import { MAX_HIGHLIGHT_CHARS, MAX_HIGHLIGHT_LINES } from "../../highlight"
import { HL_LEAD_CHARS, HL_LEAD_LINES, HL_STEP_LEAD_CHARS, HL_STEP_LEAD_LINES } from "../layout"

const charsIn = (all: readonly DiffLine[], from: number, to: number) => {
  let chars = 0
  for (let index = from; index < to; index++) chars += all[index].text.length
  return chars
}

/**
 * The stretches to read to highlight some ranges of lines, given in order. Each starts well above its first range, as
 * a comment or string may have been opened there, but never above lines the patch leaves out, which may close it.
 * Ranges near each other share a stretch. None grows past what the highlighter takes, as it would then colour nothing,
 * unless a range is that long by itself.
 */
export function highlightPasses(all: readonly DiffLine[], ranges: readonly (readonly [number, number])[]) {
  const passes: { from: number; to: number; chars: number; ranges: (readonly [number, number])[] }[] = []
  const maxLines = Math.min(HL_LEAD_LINES, Math.floor(HL_STEP_LEAD_LINES / ranges.length))
  const maxChars = Math.min(HL_LEAD_CHARS, Math.floor(HL_STEP_LEAD_CHARS / ranges.length))
  for (const range of ranges) {
    const [start, to] = range
    const own = charsIn(all, start, to)
    const leadLines = Math.min(maxLines, MAX_HIGHLIGHT_LINES - (to - start))
    const leadChars = Math.min(maxChars, MAX_HIGHLIGHT_CHARS - own)
    let from = start
    let lead = 0
    while (from > 0 && start - from < leadLines && !all[from].skipped) {
      const next = all[from - 1].text.length
      if (lead + next > leadChars) break
      lead += next
      from--
    }
    const last = passes.at(-1)
    if (last && from <= last.to && !(from === last.to && all[from].skipped) && to - last.from <= MAX_HIGHLIGHT_LINES) {
      const chars = last.chars + charsIn(all, last.to, to)
      if (chars <= MAX_HIGHLIGHT_CHARS) {
        last.to = to
        last.chars = chars
        last.ranges.push(range)
        continue
      }
    }
    passes.push({ from, to, chars: lead + own, ranges: [range] })
  }
  return passes.map(({ from, to, ranges: inside }) => ({
    from,
    to,
    wanted: (index: number) => inside.some(([lo, hi]) => index >= lo && index < hi),
  }))
}
