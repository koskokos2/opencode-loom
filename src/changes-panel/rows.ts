import { createEffect, createSignal, onCleanup } from "solid-js"
import type { Block } from "../diff/blocks"
import type { DiffLine } from "../diff/parse"
import { MIN_VIEWPORT_PX } from "./layout"

export type HunkMeta = { id: number; from: number; to: number }
export type MinimapMark = { ratio: number; kind: "a" | "d" | "b" | "m" }
export const MINIMAP_CODES = { a: 1, d: 2, b: 3, m: 4, addedFile: 5, deletedFile: 6 } as const
export const MINIMAP_COLORS = [
  "",
  "rgba(63, 185, 80, 0.85)",
  "rgba(248, 81, 73, 0.85)",
  "rgba(88, 166, 255, 0.9)",
  "rgba(163, 113, 247, 0.85)",
  "rgba(63, 185, 80, 0.45)",
  "rgba(248, 81, 73, 0.45)",
]

export type RenderRow =
  | { kind: "line"; index: number; hunkId?: number; hunkFirst?: HunkMeta; top: number; height: number }
  | {
      kind: "blended"
      delIndex: number
      addIndex: number
      hunkId?: number
      hunkFirst?: HunkMeta
      top: number
      height: number
    }
  | {
      kind: "split"
      left?: { line: DiffLine; index: number }
      right?: { line: DiffLine; index: number }
      hunkId?: number
      hunkFirst?: HunkMeta
      top: number
      height: number
    }
  | {
      kind: "gap"
      block: Extract<Block, { kind: "gap" }>
      /** The first line the gap hides, and how many. */
      first: number
      hidden: number
      top: number
      height: number
    }
  | { kind: "selbar"; top: number; height: number }
  /** Unchanged lines the patch itself leaves out, which can't be expanded. */
  | { kind: "skip"; count: number; top: number; height: number }

// A file's expanded gaps, valid while its patch and context settings (`key`) stay the same.
export type GapState = {
  key: string
  patch: string
  open: Partial<Record<number, { top: number; bottom: number } | "all">>
}

/** How far to open a gap so that lines `lo` to `hi` show, or undefined if those in it already do. */
export function showInGap(
  gap: { from: number; to: number },
  state: GapState["open"][number],
  lo: number,
  hi: number,
): { top: number; bottom: number } | undefined {
  if (state === "all") return undefined
  const { top, bottom } = state ?? { top: 0, bottom: 0 }
  const first = Math.max(lo, gap.from)
  const last = Math.min(hi, gap.to - 1)
  if (last < gap.from + top || first >= gap.to - bottom) return undefined
  const fromTop = last + 1 - gap.from
  const fromBottom = gap.to - first
  if (fromTop + bottom >= gap.to - gap.from || fromBottom + top >= gap.to - gap.from)
    return { top: gap.to - gap.from - bottom, bottom }
  return fromTop <= fromBottom ? { top: fromTop, bottom } : { top, bottom: fromBottom }
}

export const findRowStart = (items: readonly RenderRow[], y: number) => {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].top + items[mid].height <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

// The index of the section containing `y`, given each section's start offset and a final end offset.
export const sectionAt = (offsets: Float64Array, y: number) => {
  let lo = 0
  let hi = offsets.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

// The scroll offset and height of a scrolling element, updated at most once a frame.
export function createScrollViewport(element: () => HTMLElement | undefined) {
  const [viewport, setViewport] = createSignal({ top: 0, height: 0 })
  createEffect(() => {
    const target = element()
    if (!target) return
    let frame = 0
    const sync = () => {
      frame = 0
      const top = target.scrollTop
      const height = target.clientHeight
      const remaining = target.scrollHeight - height - top
      target.toggleAttribute("data-fade-top", top > 2)
      target.toggleAttribute("data-fade-bottom", remaining > 2)
      setViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync)
    }
    sync()
    target.addEventListener("scroll", schedule, { passive: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(target)
    // Both file lists keep off-screen rows as padding on the last child.
    // Filtering or folding can shrink it without resizing the viewport.
    if (target.lastElementChild) observer.observe(target.lastElementChild, { box: "border-box" })
    onCleanup(() => {
      cancelAnimationFrame(frame)
      target.removeEventListener("scroll", schedule)
      observer.disconnect()
    })
  })
  return viewport
}

export type ListWindow = { start: number; end: number; top: number; bottom: number }
export const sameWindow = (a: ListWindow, b: ListWindow) =>
  a.start === b.start && a.end === b.end && a.top === b.top && a.bottom === b.bottom

// The rows of a list (each with its `top`, sorted) that fall within the viewport plus `overscan` on either side, and
// the space to leave above and below them.
export const listWindow = (
  rows: readonly { top: number }[],
  height: number,
  viewport: { top: number; height: number },
  overscan: number,
): ListWindow => {
  const from = viewport.top - overscan
  const to = viewport.top + Math.max(viewport.height, MIN_VIEWPORT_PX) + overscan
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if ((mid + 1 < rows.length ? rows[mid + 1].top : height) <= from) lo = mid + 1
    else hi = mid
  }
  const start = lo
  hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].top < to) lo = mid + 1
    else hi = mid
  }
  const end = lo
  return {
    start,
    end,
    top: start < rows.length ? rows[start].top : height,
    bottom: end < rows.length ? height - rows[end].top : 0,
  }
}

export const findRowEnd = (items: readonly RenderRow[], y: number) => {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].top < y) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Finer than the rail's ticks on a tall screen, so neighbouring marks still join up.
const MINIMAP_STEPS = 1000

/** Where a file's changes sit along its height, at most one mark per step however long the file is. */
export function minimapMarksOf(
  rows: readonly RenderRow[],
  totalHeight: number,
  kindOf: (row: RenderRow) => MinimapMark["kind"] | undefined,
): MinimapMark[] {
  const marks: MinimapMark[] = []
  let last = -1
  for (const row of rows) {
    const kind = kindOf(row)
    if (!kind) continue
    const ratio = row.top / totalHeight
    const step = Math.floor(ratio * MINIMAP_STEPS)
    if (step === last) marks.pop()
    marks.push({ ratio, kind })
    last = step
  }
  return marks
}
