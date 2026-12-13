import type { Accessor } from "solid-js"
import { untrack } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { RenderRow } from "../rows"
import { LINE_SEARCH, nearestLine, sameSpotLine, type SpotLine, textHash } from "../scroll-spot"

export type LineLookupDeps = {
  lines: Accessor<DiffLine[]>
  rows: Accessor<{ items: RenderRow[]; totalHeight: number }>
}

export function createLineLookup(deps: LineLookupDeps) {
  const { lines, rows } = deps

  // Finds a saved line in this diff: by its line numbers when the line there has the same text, else by its text
  // nearby (lines above it changed), else the nearest line number. The old side's numbers are tried first for lines
  // it has, as an edit to the working copy leaves them alone.
  let lineIndex: { lines: readonly DiffLine[]; old: Map<number, number>; new: Map<number, number> } | undefined
  let lastFound: { lines: readonly DiffLine[]; line: SpotLine; index: number | undefined } | undefined
  const findLine = (line: SpotLine) => {
    const all = untrack(lines)
    if (lastFound?.lines === all && sameSpotLine(lastFound.line, line)) return lastFound.index
    if (lineIndex?.lines !== all) {
      const built = { lines: all, old: new Map<number, number>(), new: new Map<number, number>() }
      all.forEach((item, index) => {
        if (item.old !== undefined && item.kind !== "add") built.old.set(item.old, index)
        if (item.new !== undefined && item.kind !== "del") built.new.set(item.new, index)
      })
      lineIndex = built
    }
    const same = (index: number) => all[index].kind === line.kind && textHash(all[index].text) === line.hash
    const guess =
      (line.old !== undefined ? lineIndex.old.get(line.old) : undefined) ??
      (line.new !== undefined ? lineIndex.new.get(line.new) : undefined)
    let index: number | undefined
    if (guess !== undefined && same(guess)) index = guess
    else {
      const from = guess ?? nearestLine(all, line)
      for (let step = 1; step <= LINE_SEARCH && index === undefined && from !== undefined; step++) {
        if (from - step >= 0 && same(from - step)) index = from - step
        else if (from + step < all.length && same(from + step)) index = from + step
      }
      index ??= from
    }
    lastFound = { lines: all, line, index }
    return index
  }
  // Where each line's row sits in the row list, for lines whose rows aren't mounted.
  let rowIndex: { rows: RenderRow[]; at: Map<number, number> } | undefined
  const rowOf = (index: number) => {
    const items = untrack(rows).items
    if (rowIndex?.rows !== items) {
      const at = new Map<number, number>()
      items.forEach((item, ordinal) => {
        if (item.kind === "line") at.set(item.index, ordinal)
        else if (item.kind === "blended") at.set(item.delIndex, ordinal).set(item.addIndex, ordinal)
        else if (item.kind === "split") {
          if (item.left) at.set(item.left.index, ordinal)
          if (item.right) at.set(item.right.index, ordinal)
        } else if (item.kind === "gap") for (let i = item.first; i < item.first + item.hidden; i++) at.set(i, ordinal)
      })
      rowIndex = { rows: items, at }
    }
    const ordinal = rowIndex.at.get(index)
    return ordinal === undefined ? undefined : { ordinal, row: items[ordinal] }
  }
  return { findLine, rowOf }
}
