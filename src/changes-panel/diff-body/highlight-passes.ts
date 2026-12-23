import type { DiffLine } from "../../diff/parse"
import { HL_LEAD_CHARS, HL_LEAD_LINES } from "../layout"

/**
 * The stretches to read to highlight some ranges of lines, given in order. Each starts well above its first range, as
 * a comment or string may have been opened there, but never above lines the patch leaves out, which may close it.
 * Ranges near each other share a stretch, so no line is read twice.
 */
export function highlightPasses(all: readonly DiffLine[], ranges: readonly (readonly [number, number])[]) {
  const passes: { from: number; to: number; ranges: (readonly [number, number])[] }[] = []
  for (const range of ranges) {
    const last = passes.at(-1)
    let from = range[0]
    let chars = 0
    while (from > (last?.to ?? 0) && range[0] - from < HL_LEAD_LINES && !all[from].skipped) {
      chars += all[from - 1].text.length
      if (chars > HL_LEAD_CHARS) break
      from--
    }
    if (last && from === last.to && !all[from].skipped) {
      last.to = range[1]
      last.ranges.push(range)
    } else passes.push({ from, to: range[1], ranges: [range] })
  }
  return passes.map(({ from, to, ranges: inside }) => ({
    from,
    to,
    wanted: (index: number) => inside.some(([lo, hi]) => index >= lo && index < hi),
  }))
}
