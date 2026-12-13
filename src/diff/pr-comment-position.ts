import type { DiffLine } from "./parse"

// GitHub's PR diff keeps this many unchanged lines around each change, and only lines inside it take comments.
const GITHUB_CONTEXT_LINES = 3

export type PrCommentPosition = {
  line: number
  side: "LEFT" | "RIGHT"
  startLine?: number
  startSide?: "LEFT" | "RIGHT"
}

/**
 * Where a review comment on `lines[from..to]` goes in GitHub's PR diff, or undefined when GitHub wouldn't accept it.
 * The lines must come from the same diff GitHub shows (same base and head, whitespace not ignored). An unchanged line
 * counts when it's within GITHUB_CONTEXT_LINES of a change; two changes that close share one section, so this also
 * keeps a range from spanning sections. A range anchors on new-file lines when it has any, else on removed lines; a
 * one-line edit selected as removed plus added comments on the added line.
 */
export function prCommentPosition(lines: readonly DiffLine[], from: number, to: number): PrCommentPosition | undefined {
  // A change's place in new-file numbering: an added line at its number, a removed line just before the next
  // new-file line (or just after the previous one at the end of a file).
  const positions: number[] = []
  let nextNew: number | undefined
  const nextNewAt = Array.from<number | undefined>({ length: lines.length })
  for (let i = lines.length - 1; i >= 0; i--) {
    nextNewAt[i] = nextNew
    if (lines[i].new !== undefined) nextNew = lines[i].new
  }
  let prevNew = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.kind === "add" && line.new !== undefined) positions.push(line.new)
    if (line.kind === "del") positions.push(nextNewAt[i] !== undefined ? nextNewAt[i]! - 0.5 : prevNew + 0.5)
    if (line.new !== undefined) prevNew = line.new
  }
  positions.sort((a, b) => a - b)
  const inDiff = (n: number) => {
    let low = 0
    let high = positions.length - 1
    let best = Infinity
    while (low <= high) {
      const mid = (low + high) >> 1
      best = Math.min(best, Math.ceil(Math.abs(n - positions[mid])))
      if (positions[mid] < n) low = mid + 1
      else high = mid - 1
    }
    return best <= GITHUB_CONTEXT_LINES
  }

  let picked = lines.slice(from, to + 1)
  if (picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add") picked = [picked[1]]
  if (picked.length === 0) return undefined
  let lastNew: number | undefined
  for (const line of picked) {
    if (line.kind === "context" && (line.new === undefined || !inDiff(line.new))) return undefined
    if (line.new === undefined) continue
    // Unchanged lines hidden between two selected lines (a collapsed stretch) must be in the diff too.
    if (lastNew !== undefined && line.new - lastNew > 1) {
      if (line.new - lastNew - 1 > 2 * GITHUB_CONTEXT_LINES) return undefined
      for (let n = lastNew + 1; n < line.new; n++) if (!inDiff(n)) return undefined
    }
    lastNew = line.new
  }

  const right = picked.filter((line) => line.new !== undefined).map((line) => line.new!)
  const left = picked.filter((line) => line.kind === "del" && line.old !== undefined).map((line) => line.old!)
  const [numbers, side] = right.length > 0 ? ([right, "RIGHT"] as const) : ([left, "LEFT"] as const)
  if (numbers.length === 0) return undefined
  const first = numbers[0]
  const last = numbers[numbers.length - 1]
  return first === last ? { line: last, side } : { line: last, side, startLine: first, startSide: side }
}
