import type { DiffLine } from "../diff/parse"
import type { RenderRow } from "./rows"

export type Side = "left" | "right"
/** A file's diff as it's laid out, including the rows that aren't mounted. */
export type ShownCode = { patch: string; rows: readonly RenderRow[]; lines: readonly DiffLine[] }
/** An end of a text selection: a character of a line, by the line's index in its file's diff. */
export type CodeSpot = { path: string; index: number; chars: number }

/** The line a row stands for: the new one of an edit drawn as one row, and one side's in split view. */
export function lineOf(row: RenderRow, side: Side): number | undefined {
  if (row.kind === "line") return row.index
  if (row.kind === "blended") return row.addIndex
  return row.kind === "split" ? row[side]?.index : undefined
}

/** Where a line is in the row list. A line folded away since is at the row that hides it. */
export function rowAt(rows: readonly RenderRow[], index: number) {
  return rows.findIndex((row) => {
    if (row.kind === "line") return row.index === index
    if (row.kind === "blended") return row.addIndex === index || row.delIndex === index
    if (row.kind === "split") return row.left?.index === index || row.right?.index === index
    return row.kind === "gap" && index >= row.first && index < row.first + row.hidden
  })
}

/** A spot in a newer version of its file, when every line up to it, or every line from it on, is still the same. */
export function movedSpot(spot: CodeSpot, old: readonly DiffLine[], now: readonly DiffLine[]): CodeSpot | undefined {
  const same = (at: number, to: number) => old[at].kind === now.at(to)?.kind && old[at].text === now[to].text
  const by = now.length - old.length
  const every = (from: number, to: number, shift: number) => {
    for (let at = from; at < to; at++) if (at + shift < 0 || !same(at, at + shift)) return false
    return true
  }
  if (every(0, spot.index + 1, 0)) return spot
  return every(spot.index, old.length, by) ? { ...spot, index: spot.index + by } : undefined
}

/** The code between two spots, whichever comes first, in the order of `files`. */
export function codeBetween(
  files: readonly (readonly [path: string, shown: ShownCode])[],
  a: CodeSpot,
  b: CodeSpot,
  side: Side,
): string | undefined {
  const place = (spot: CodeSpot) => {
    const file = files.findIndex(([path]) => path === spot.path)
    return { file, row: file < 0 ? -1 : rowAt(files[file][1].rows, spot.index), chars: spot.chars }
  }
  let [from, to] = [place(a), place(b)]
  if (from.row < 0 || to.row < 0) return undefined
  if ((from.file - to.file || from.row - to.row || from.chars - to.chars) > 0) [from, to] = [to, from]
  const out: string[] = []
  for (let file = from.file; file <= to.file; file++) {
    const { rows, lines } = files[file][1]
    const first = file === from.file ? from.row : 0
    const last = file === to.file ? to.row : rows.length - 1
    for (let at = first; at <= last; at++) {
      const index = lineOf(rows[at], side)
      if (index === undefined) continue
      const start = file === from.file && at === from.row ? from.chars : 0
      const end = file === to.file && at === to.row ? to.chars : undefined
      out.push(lines[index].text.slice(start, end))
    }
  }
  return out.join("\n")
}
