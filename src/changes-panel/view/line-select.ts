import type { Accessor, Setter } from "solid-js"
import { onCleanup } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { LineSelection } from "../line-selection"
import type { GapState } from "../rows"
import type { createCommentKeeper } from "./comment-keeper"

export type LineSelectDeps = {
  comment: Pick<ReturnType<typeof createCommentKeeper>, "leave" | "writing">
  draggingPath: Accessor<string | undefined>
  lineSelection: Accessor<LineSelection | undefined>
  scroller: () => HTMLElement | undefined
  setCommentOpen: Setter<boolean>
  setDraggingPath: Setter<string | undefined>
  setLineSelection: Setter<LineSelection | undefined>
}

export function createLineSelect(deps: LineSelectDeps) {
  const { comment, draggingPath, lineSelection, scroller, setCommentOpen, setDraggingPath, setLineSelection } = deps
  const gapStates = new Map<string, GapState>()
  const chunkMemory = new Map<string, Map<number, number>>()
  let pendingClear: { anchor: number; index: number } | undefined
  const stopDrag = (event: PointerEvent) => {
    setDraggingPath(undefined)
    if (!pendingClear) return
    pendingClear = undefined
    if (event.type === "pointerup" && !comment.writing()) setLineSelection(undefined)
  }
  window.addEventListener("pointerup", stopDrag)
  window.addEventListener("pointercancel", stopDrag)
  onCleanup(() => {
    window.removeEventListener("pointerup", stopDrag)
    window.removeEventListener("pointercancel", stopDrag)
  })
  const lineRangeOf = (sel: LineSelection) => {
    const from = Math.min(sel.anchor, sel.focus)
    const to = Math.max(sel.anchor, sel.focus)
    const picked = sel.lines.slice(from, to + 1)
    const numOf = (line: DiffLine | undefined) => (line ? (line.kind === "del" ? line.old : line.new) : undefined)
    const isBlendedSingle = picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add"
    const start = isBlendedSingle ? picked[1].new : numOf(picked[0])
    const end = numOf(picked[picked.length - 1])
    const label =
      start !== undefined && end !== undefined
        ? start === end
          ? `L${start}`
          : `L${start}–${end}`
        : `${picked.length}L`
    return { from, to, picked, label }
  }
  const selectionFor = (path: string) => {
    const sel = lineSelection()
    return sel && sel.path === path ? sel : undefined
  }
  /** Selects other lines, putting away a comment written about the ones before. */
  const startOver = (selection: LineSelection) => {
    scroller()?.focus({ preventScroll: true })
    comment.leave()
    setCommentOpen(false)
    setLineSelection(selection)
  }
  const startLineSelect = (
    path: string,
    index: number,
    all: readonly DiffLine[],
    shift: boolean,
    fromIndex?: number,
  ) => {
    window.getSelection()?.removeAllRanges()
    const current = selectionFor(path)
    if (!comment.writing()) {
      scroller()?.focus({ preventScroll: true })
      setCommentOpen(false)
    }
    if (shift && current) {
      setLineSelection({ ...current, focus: index, lines: all })
      return
    }
    const anchor = fromIndex ?? index
    setDraggingPath(path)
    if (current) {
      const from = Math.min(current.anchor, current.focus)
      const to = Math.max(current.anchor, current.focus)
      // A press inside the selection clears it on release, unless the pointer drags off to start a new range.
      if (from <= anchor && index <= to) {
        pendingClear = { anchor, index }
        return
      }
    }
    startOver({ path, anchor, focus: index, lines: all })
  }
  const extendLineSelect = (path: string, index: number, all: readonly DiffLine[]) => {
    if (draggingPath() !== path) return
    const current = selectionFor(path)
    if (!current) return
    if (pendingClear) {
      if (pendingClear.index === index) return
      const anchor = pendingClear.anchor
      pendingClear = undefined
      startOver({ path, anchor, focus: index, lines: all })
      return
    }
    if (current.focus === index) return
    setLineSelection({ ...current, focus: index, lines: all })
  }
  const fitLineSelection = (path: string, ends: { anchor: number; focus: number }) =>
    setLineSelection((current) => (current?.path === path ? { ...current, ...ends } : current))
  const clearLineSelection = (path?: string) => {
    setLineSelection((current) => {
      if (!current || (path && current.path !== path)) return current
      setCommentOpen(false)
      return undefined
    })
  }
  return {
    chunkMemory,
    clearLineSelection,
    extendLineSelect,
    fitLineSelection,
    gapStates,
    lineRangeOf,
    selectionFor,
    startLineSelect,
  }
}
