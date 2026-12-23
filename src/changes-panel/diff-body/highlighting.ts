import type { Accessor } from "solid-js"
import { batch, createEffect, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { BlendedPair, TextRange } from "../../diff/inline"
import type { DiffLine } from "../../diff/parse"
import { highlightDiffSlice, languageOf, plainBlendedLine, plainDiffLine } from "../../highlight"
import type { FileDiff } from "../../rpc/git-types"
import { getHighlightCache, patchKey } from "../caches"
import type { DiffBodyProps } from "../diff-body-props"
import { highlightPasses } from "./highlight-passes"
import { SCROLL_HL_DEBOUNCE_MS, WHOLE_FILE_HL_LIMIT, WINDOW_HL_PAD } from "../layout"
import type { RenderRow } from "../rows"
import { keepSelection } from "../view/code-selection"

export type HighlightingDeps = {
  blended: Accessor<Map<number, BlendedPair>>
  diff: Accessor<FileDiff | undefined>
  inline: Accessor<Map<number, TextRange[]>>
  lines: Accessor<DiffLine[]>
  linesEl: Accessor<HTMLDivElement | undefined>
  mountedRows: Accessor<RenderRow[]>
  props: DiffBodyProps
  skipHl: Accessor<boolean>
}

export function createHighlighting(deps: HighlightingDeps) {
  const { blended, diff, inline, lines, linesEl, mountedRows, props, skipHl } = deps

  // Highlight asynchronously off the initial paint frame; big files only highlight the visible line window on demand.
  const [highlighted, setHighlighted] = createStore<Partial<Record<number, string>>>({})
  const [highlightedBlended, setHighlightedBlended] = createStore<Partial<Record<number, string>>>({})
  createEffect(() => {
    const patch = diff()?.patch ?? ""
    const path = props.file.path
    const all = lines()
    if (!patch || all.length === 0 || skipHl()) {
      setHighlighted(reconcile({}))
      setHighlightedBlended(reconcile({}))
      return
    }
    const cache = getHighlightCache(patchKey(path, patch))
    if (cache.lines.size === 0) {
      setHighlighted(reconcile({}))
      setHighlightedBlended(reconcile({}))
    } else {
      const seededLines: Record<number, string> = {}
      for (const [index, value] of cache.lines) seededLines[index] = value
      const seededBlended: Record<number, string> = {}
      for (const [index, value] of cache.blended) seededBlended[index] = value
      setHighlighted(reconcile(seededLines))
      setHighlightedBlended(reconcile(seededBlended))
    }
  })

  createEffect(() => {
    const patch = diff()?.patch ?? ""
    const path = props.file.path
    const language = languageOf(path)
    const all = lines()
    const visible = mountedRows()
    if (!patch || !language || all.length === 0 || visible.length === 0 || skipHl()) return
    const cache = getHighlightCache(patchKey(path, patch))
    const ranges: [number, number][] = []
    if (all.length <= WHOLE_FILE_HL_LIMIT) {
      ranges.push([0, all.length])
    } else {
      // Group visible lines into contiguous runs so collapsed gaps between hunks are never highlighted.
      const indices: number[] = []
      for (const row of visible) {
        if (row.kind === "line") indices.push(row.index)
        else if (row.kind === "blended") {
          indices.push(row.delIndex, row.addIndex)
        } else if (row.kind === "split") {
          if (row.left) indices.push(row.left.index)
          if (row.right) indices.push(row.right.index)
        }
      }
      if (indices.length === 0) return
      indices.sort((a, b) => a - b)
      let runStart = Math.max(0, indices[0] - WINDOW_HL_PAD)
      let runEnd = Math.min(all.length, indices[0] + 1 + WINDOW_HL_PAD)
      for (let k = 1; k < indices.length; k++) {
        const nextStart = Math.max(0, indices[k] - WINDOW_HL_PAD)
        const nextEnd = Math.min(all.length, indices[k] + 1 + WINDOW_HL_PAD)
        if (nextStart <= runEnd) runEnd = Math.max(runEnd, nextEnd)
        else {
          ranges.push([runStart, runEnd])
          runStart = nextStart
          runEnd = nextEnd
        }
      }
      ranges.push([runStart, runEnd])
    }
    const missingRanges = ranges.filter(([lo, hi]) => {
      for (let i = lo; i < hi; i++) if (!cache.lines.has(i)) return true
      return false
    })
    if (missingRanges.length === 0) return
    const currentInline = inline()
    const currentBlended = blended()
    // Highlight immediately on first paint; debounce slightly once already painted so fast scroll skips blur frames.
    const delay = cache.lines.size === 0 ? 0 : SCROLL_HL_DEBOUNCE_MS
    const timer = setTimeout(() => {
      const draw = () => {
        for (const { from, to, wanted } of highlightPasses(all, missingRanges)) {
          const slice = highlightDiffSlice(all, from, to, language, currentInline, currentBlended, wanted)
          for (const [index, value] of slice.lines) {
            cache.lines.set(index, value)
            setHighlighted(index, value)
          }
          for (const [index, value] of slice.blended) {
            cache.blended.set(index, value)
            setHighlightedBlended(index, value)
          }
        }
      }
      keepSelection(() => batch(draw))
    }, delay)
    onCleanup(() => clearTimeout(timer))
  })

  const htmlOf = (index: number) => {
    const ready = highlighted[index]
    if (ready !== undefined) return ready
    const line = lines().at(index)
    return line ? plainDiffLine(line, inline().get(index)) : " "
  }

  const blendedHtmlOf = (delIndex: number, addIndex: number) => {
    const ready = highlightedBlended[delIndex]
    if (ready !== undefined) return ready
    const pair = blended().get(delIndex)
    const oldLine = lines().at(delIndex)
    const newLine = lines().at(addIndex)
    if (!pair || !oldLine || !newLine) return htmlOf(addIndex)
    return plainBlendedLine(oldLine.text, newLine.text, pair.ops)
  }

  // Apply gutter selection directly to mounted DOM rows so dragging never triggers per-line reactive fan-out.
  createEffect(() => {
    const sel = props.selection()
    void mountedRows()
    void props.layout
    void props.wrap
    const container = linesEl()
    if (!container) return
    const lo = sel ? Math.min(sel.anchor, sel.focus) : -1
    const hi = sel ? Math.max(sel.anchor, sel.focus) : -1
    for (const el of container.querySelectorAll<HTMLElement>("[data-idx]")) {
      const idx = Number(el.dataset.idx)
      const fromIdx = el.dataset.idxFrom !== undefined ? Number(el.dataset.idxFrom) : idx
      const on = sel !== undefined && ((idx >= lo && idx <= hi) || (fromIdx >= lo && fromIdx <= hi))
      if (on) el.setAttribute("data-selected", "")
      else el.removeAttribute("data-selected")
    }
  })
  return { blendedHtmlOf, htmlOf }
}
