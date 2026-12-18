import type { Accessor } from "solid-js"
import { createEffect, createMemo } from "solid-js"
import type { Block } from "../../diff/blocks"
import type { BlendedPair } from "../../diff/inline"
import type { MovedInfo } from "../../diff/moved"
import { type DiffLine, splitRowsOf } from "../../diff/parse"
import type { DiffBodyProps } from "../diff-body-props"
import { GAP_HEIGHT, LINE_HEIGHT, SELBAR_HEIGHT } from "../layout"
import type { HunkMeta, MinimapMark, RenderRow } from "../rows"

export type DiffRowsDeps = {
  blended: Accessor<Map<number, BlendedPair>>
  blocks: Accessor<Block[]>
  lines: Accessor<DiffLine[]>
  moved: Accessor<Map<number, MovedInfo>>
  open: Partial<Record<number, "all" | { top: number; bottom: number }>>
  props: DiffBodyProps
}

export function createDiffRows(deps: DiffRowsDeps) {
  const { blended, blocks, lines, moved, open, props } = deps

  // Partial staging applies to modified tracked files, and unstaging also to newly added ones, without `-w`
  // (whitespace-ignored patches don't match real file bytes).
  const partialCaps = createMemo((): { stage?: "stage" | "unstage"; discard: boolean; newFile?: boolean } => {
    if (props.readOnly || props.mode === "range" || props.mode === "turn" || props.ignoreWhitespace)
      return { discard: false }
    const unstageable = props.file.staged === "M" || props.file.staged === "A"
    const unstage = { stage: "unstage", discard: false, newFile: props.file.staged === "A" } as const
    if (props.mode === "unstaged") {
      return props.file.unstaged === "M" ? { stage: "stage", discard: true } : { discard: false }
    }
    if (props.mode === "staged") return unstageable ? unstage : { discard: false }
    if (!props.file.staged && props.file.unstaged === "M") return { stage: "stage", discard: true }
    if (unstageable && !props.file.unstaged) return unstage
    return { discard: false }
  })

  // Contiguous changed-line hunks, indexed by line index so rows carry hunk ownership for floating hover icons.
  const hunksByLine = createMemo(() => {
    const all = lines()
    const map = new Map<number, HunkMeta>()
    let id = 0
    let i = 0
    while (i < all.length) {
      if (all[i].kind === "context") {
        i++
        continue
      }
      const from = i
      while (i < all.length && all[i].kind !== "context") i++
      const meta: HunkMeta = { id: id++, from, to: i }
      for (let k = from; k < i; k++) map.set(k, meta)
    }
    return map
  })

  // Flat row list covering lines, blended edits, split pairs, gap bars, and the inline selection bar so virtualization stays O(visible).
  const rows = createMemo(() => {
    const all = lines()
    const hunkMap = hunksByLine()
    const blendMap = props.layout === "unified" ? blended() : undefined
    const sel = !props.dragging() ? props.selection() : undefined
    const selHi = sel ? Math.max(sel.anchor, sel.focus) : -1
    const seenHunks = new Set<number>()
    const items: RenderRow[] = []
    let y = 0
    const maybeSelBar = (lastIdx: number, alsoIdx?: number) => {
      if (selHi !== -1 && (lastIdx === selHi || (alsoIdx !== undefined && alsoIdx === selHi))) {
        items.push({ kind: "selbar", top: y, height: SELBAR_HEIGHT })
        y += SELBAR_HEIGHT
      }
    }
    const skipsShown = new Set<number>()
    const maybeSkip = (index: number | undefined) => {
      if (index === undefined) return
      const count = all[index]?.skipped
      if (!count || skipsShown.has(index)) return
      skipsShown.add(index)
      items.push({ kind: "skip", count, top: y, height: GAP_HEIGHT })
      y += GAP_HEIGHT
    }
    const pushRun = (from: number, to: number) => {
      if (from >= to) return
      if (props.layout === "split") {
        for (const pair of splitRowsOf(all, from, to)) {
          maybeSkip(pair.left?.index)
          maybeSkip(pair.right?.index)
          const hunk = (pair.left && hunkMap.get(pair.left.index)) ?? (pair.right && hunkMap.get(pair.right.index))
          let hunkFirst: HunkMeta | undefined
          if (hunk && !seenHunks.has(hunk.id)) {
            seenHunks.add(hunk.id)
            hunkFirst = hunk
          }
          items.push({
            kind: "split",
            left: pair.left,
            right: pair.right,
            hunkId: hunk?.id,
            hunkFirst,
            top: y,
            height: LINE_HEIGHT,
          })
          y += LINE_HEIGHT
          if (
            selHi !== -1 &&
            ((pair.left && pair.left.index === selHi) || (pair.right && pair.right.index === selHi))
          ) {
            items.push({ kind: "selbar", top: y, height: SELBAR_HEIGHT })
            y += SELBAR_HEIGHT
          }
        }
        return
      }
      for (let index = from; index < to; index++) {
        maybeSkip(index)
        const pair = blendMap?.get(index)
        if (pair && pair.addIndex < to) {
          maybeSkip(pair.addIndex)
          const hunk = hunkMap.get(index)
          let hunkFirst: HunkMeta | undefined
          if (hunk && !seenHunks.has(hunk.id)) {
            seenHunks.add(hunk.id)
            hunkFirst = hunk
          }
          items.push({
            kind: "blended",
            delIndex: pair.delIndex,
            addIndex: pair.addIndex,
            hunkId: hunk?.id,
            hunkFirst,
            top: y,
            height: LINE_HEIGHT,
          })
          y += LINE_HEIGHT
          maybeSelBar(pair.addIndex, pair.delIndex)
          index = pair.addIndex
          continue
        }
        const hunk = hunkMap.get(index)
        let hunkFirst: HunkMeta | undefined
        if (hunk && !seenHunks.has(hunk.id)) {
          seenHunks.add(hunk.id)
          hunkFirst = hunk
        }
        items.push({ kind: "line", index, hunkId: hunk?.id, hunkFirst, top: y, height: LINE_HEIGHT })
        y += LINE_HEIGHT
        maybeSelBar(index)
      }
    }
    for (const block of blocks()) {
      if (block.kind === "lines") {
        pushRun(block.from, block.to)
        continue
      }
      if (props.showAllLines) {
        pushRun(block.from, block.to)
        continue
      }
      const state = open[block.id]
      if (state === "all") {
        pushRun(block.from, block.to)
        continue
      }
      const top = state?.top ?? 0
      const bottom = state?.bottom ?? 0
      const hidden = block.to - block.from - top - bottom
      maybeSkip(block.from)
      pushRun(block.from, block.from + top)
      if (hidden > 0) {
        items.push({ kind: "gap", block, first: block.from + top, hidden, top: y, height: GAP_HEIGHT })
        y += GAP_HEIGHT
      }
      pushRun(block.to - bottom, block.to)
    }
    return { items, totalHeight: y }
  })

  // Report downsampled change positions to the panel's canvas minimap rail; they stay while the section is unmounted.
  createEffect(() => {
    const { items, totalHeight } = rows()
    const all = lines()
    const movedMap = moved()
    if (totalHeight <= 0 || items.length === 0) {
      props.onMarks([])
      return
    }
    const raw: MinimapMark[] = []
    const step = Math.max(1, Math.floor(items.length / 180))
    for (let i = 0; i < items.length; i += step) {
      const row = items[i]
      let kind: MinimapMark["kind"] | undefined
      if (row.kind === "blended") kind = "b"
      else if (row.kind === "line") {
        if (movedMap.has(row.index)) kind = "m"
        else if (all[row.index]?.kind === "add") kind = "a"
        else if (all[row.index]?.kind === "del") kind = "d"
      } else if (row.kind === "split") {
        if ((row.left && movedMap.has(row.left.index)) || (row.right && movedMap.has(row.right.index))) kind = "m"
        else if (row.right?.line.kind === "add") kind = "a"
        else if (row.left?.line.kind === "del") kind = "d"
      }
      if (kind) raw.push({ ratio: row.top / totalHeight, kind })
    }
    props.onMarks(raw)
  })
  return { partialCaps, rows }
}
