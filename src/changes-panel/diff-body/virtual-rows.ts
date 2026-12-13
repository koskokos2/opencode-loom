import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { DiffBodyProps } from "../diff-body-props"
import { OVERSCAN_PX, VIRTUALIZE_THRESHOLD, WRAP_CHUNK_SIZE } from "../layout"
import { findRowEnd, findRowStart, type ListWindow, type RenderRow, sameWindow, sectionAt } from "../rows"

export type VirtualRowsDeps = {
  lines: Accessor<DiffLine[]>
  props: DiffBodyProps
  rows: Accessor<{ items: RenderRow[]; totalHeight: number }>
}

export function createVirtualRows(deps: VirtualRowsDeps) {
  const { lines, props, rows } = deps

  const virtualized = () => !props.wrap && rows().items.length > VIRTUALIZE_THRESHOLD
  const wrapChunked = () => props.wrap && rows().items.length > VIRTUALIZE_THRESHOLD
  const [windowRange, setWindowRange] = createSignal<{ start: number; end: number }>({ start: 0, end: 0 })
  const [bodyEl, setBodyEl] = createSignal<HTMLDivElement>()
  const [linesEl, setLinesEl] = createSignal<HTMLDivElement>()
  const gutterStyle = createMemo(() => {
    let max = 0
    for (const line of lines()) max = Math.max(max, line.old ?? 0, line.new ?? 0)
    return { "--wcp-digits": String(String(max).length) }
  })

  // The panel can scroll to where sections above will settle before their new heights reach the DOM, so a window
  // measured then is placed against stale layout and nothing scrolls afterwards to correct it. Once the frame has
  // laid out, a body that has moved within the scroll content is measured again.
  const [relayout, setRelayout] = createSignal(0)
  let relayoutFrame = 0
  let measuredTop = 0
  onCleanup(() => cancelAnimationFrame(relayoutFrame))
  const contentTop = (root: HTMLElement, body: HTMLElement) =>
    body.offsetParent === root
      ? body.offsetTop
      : body.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
  const bodyTop = (root: HTMLElement, body: HTMLElement, vp: { top: number }) => {
    const offsetParent = body.offsetParent === root
    const relTop = offsetParent
      ? body.offsetTop - vp.top
      : body.getBoundingClientRect().top - root.getBoundingClientRect().top
    measuredTop = relTop + (offsetParent ? vp.top : root.scrollTop)
    cancelAnimationFrame(relayoutFrame)
    relayoutFrame = requestAnimationFrame(() => {
      relayoutFrame = 0
      if (body.isConnected && Math.abs(contentTop(root, body) - measuredTop) >= 1) setRelayout((v) => v + 1)
    })
    return relTop
  }

  const measureWindow = () => {
    const { items, totalHeight } = rows()
    if (!virtualized()) {
      setWindowRange((prev) => (prev.start === 0 && prev.end === items.length ? prev : { start: 0, end: items.length }))
      return
    }
    const root = props.root
    const body = bodyEl()
    const vp = props.viewport()
    if (!root || !body || vp.height === 0) {
      const end = Math.min(items.length, 100)
      setWindowRange((prev) => (prev.start === 0 && prev.end === end ? prev : { start: 0, end }))
      return
    }
    const relTop = bodyTop(root, body, vp)
    const viewStart = Math.max(0, -relTop - OVERSCAN_PX)
    const viewEnd = Math.min(totalHeight, -relTop + vp.height + OVERSCAN_PX)
    if (viewEnd <= 0 || viewStart >= totalHeight) {
      setWindowRange((prev) => (prev.start === 0 && prev.end === 0 ? prev : { start: 0, end: 0 }))
      return
    }
    const start = findRowStart(items, viewStart)
    const end = findRowEnd(items, viewEnd)
    setWindowRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }

  createEffect(() => {
    void rows()
    void props.wrap
    void bodyEl()
    if (virtualized()) {
      void props.viewport()
      void relayout()
    }
    measureWindow()
  })

  const visibleRows = createMemo(() => {
    const { items } = rows()
    if (!virtualized()) return items
    const { start, end } = windowRange()
    return items.slice(start, end)
  })

  const topSpacer = () => {
    if (!virtualized()) return 0
    const { items } = rows()
    const { start } = windowRange()
    return start > 0 && start < items.length ? items[start].top : 0
  }

  const bottomSpacer = () => {
    if (!virtualized()) return 0
    const { items, totalHeight } = rows()
    const { start, end } = windowRange()
    if (start === end) return totalHeight
    if (end >= items.length) return 0
    const last = items[end - 1]
    return Math.max(0, totalHeight - (last.top + last.height))
  }

  const wrapChunks = createMemo(() => {
    const items = rows().items
    const chunks: { index: number; rows: RenderRow[]; natural: number }[] = []
    for (let i = 0; i < items.length; i += WRAP_CHUNK_SIZE) {
      const chunk = items.slice(i, i + WRAP_CHUNK_SIZE)
      chunks.push({ index: chunks.length, rows: chunk, natural: chunk.reduce((sum, row) => sum + row.height, 0) })
    }
    return chunks
  })
  // Wrapped rows vary in height, so a long wrapped diff mounts only the chunks near the viewport. The rest are spacers
  // sized from each chunk's measured height, or its unwrapped height grown as much as the measured chunks grew.
  // Kept by the panel across remounts, so a section's height doesn't depend on which of its chunks happen to be
  // mounted, which changes as the section scrolls in and out of view.
  const chunkHeights = untrack(() => props.savedChunks?.() ?? new Map<number, number>())
  const [chunkVersion, setChunkVersion] = createSignal(0)
  createEffect(
    on(
      wrapChunks,
      () => {
        chunkHeights.clear()
        setChunkVersion((v) => v + 1)
      },
      { defer: true },
    ),
  )
  const chunkObserver = new ResizeObserver((entries) => {
    let changed = false
    for (const entry of entries) {
      const element = entry.target
      if (!(element instanceof HTMLElement) || !element.isConnected) continue
      const index = Number(element.dataset.chunk)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- older WebKit leaves out borderBoxSize
      const height = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight
      // No height means the panel is hidden, as for the panel's sections.
      if (height === 0 || chunkHeights.get(index) === height) continue
      chunkHeights.set(index, height)
      changed = true
    }
    if (changed) setChunkVersion((v) => v + 1)
  })
  onCleanup(() => chunkObserver.disconnect())
  const bindChunk = (element: HTMLElement) => {
    chunkObserver.observe(element)
    onCleanup(() => chunkObserver.unobserve(element))
  }
  const chunkOffsets = createMemo(() => {
    void chunkVersion()
    const chunks = wrapChunks()
    let measured = 0
    let natural = 0
    for (const [index, height] of chunkHeights) {
      if (index >= chunks.length) continue
      measured += height
      natural += chunks[index].natural
    }
    const growth = natural > 0 ? measured / natural : 1
    const offsets = new Float64Array(chunks.length + 1)
    for (let i = 0; i < chunks.length; i++) {
      offsets[i + 1] = offsets[i] + (chunkHeights.get(i) ?? chunks[i].natural * growth)
    }
    return offsets
  })
  const chunkWindow = createMemo(
    (): ListWindow => {
      if (!wrapChunked()) return { start: 0, end: 0, top: 0, bottom: 0 }
      const offsets = chunkOffsets()
      const count = offsets.length - 1
      const total = offsets[count]
      const root = props.root
      const body = bodyEl()
      const vp = props.viewport()
      void relayout()
      if (!root || !body || vp.height === 0) {
        const end = Math.min(count, 2)
        return { start: 0, end, top: 0, bottom: total - offsets[end] }
      }
      const relTop = bodyTop(root, body, vp)
      const from = -relTop - OVERSCAN_PX
      const to = -relTop + vp.height + OVERSCAN_PX
      if (to <= 0) return { start: 0, end: 0, top: 0, bottom: total }
      const start = Math.min(count, sectionAt(offsets, from))
      const end = Math.min(count, sectionAt(offsets, to) + 1)
      return { start, end, top: offsets[start], bottom: total - offsets[end] }
    },
    undefined,
    { equals: sameWindow },
  )
  const visibleChunks = createMemo(() => {
    const { start, end } = chunkWindow()
    return wrapChunks().slice(start, end)
  })
  // The rows in the DOM, whichever way the diff is windowed.
  const mountedRows = createMemo(() => (wrapChunked() ? visibleChunks().flatMap((chunk) => chunk.rows) : visibleRows()))
  return {
    bindChunk,
    bodyEl,
    bottomSpacer,
    chunkHeights,
    chunkOffsets,
    chunkWindow,
    gutterStyle,
    linesEl,
    mountedRows,
    setBodyEl,
    setChunkVersion,
    setLinesEl,
    topSpacer,
    visibleChunks,
    visibleRows,
    wrapChunked,
    wrapChunks,
  }
}
