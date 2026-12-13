import type { Accessor, Setter } from "solid-js"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import { unwrap } from "solid-js/store"
import type { ChangedFile } from "../../rpc/git-types"
import { MINIMAP_REDRAW_MS } from "../layout"
import { MINIMAP_CODES, MINIMAP_COLORS, type MinimapMark } from "../rows"
import type { createFileList } from "./files"

export type MinimapDeps = {
  collapsedFiles: ReturnType<typeof createFileList>["collapsedFiles"]
  layout: ReturnType<typeof createFileList>["layout"]
  scroller: Accessor<HTMLElement | undefined>
  scrollForPerson: (y: number) => void
  scrollHeight: Accessor<number>
  scrollViewport: Accessor<{ top: number; height: number }>
  sectionEstimates: Accessor<{
    files: ChangedFile[]
    estimates: Float64Array<ArrayBuffer>
    collapsed: Uint8Array<ArrayBuffer>
    tints: Uint8Array<ArrayBuffer>
  }>
  sectionModel: Accessor<{ files: ChangedFile[]; offsets: Float64Array<ArrayBuffer> }>
  setScrollHeight: Setter<number>
}

export function createMinimap(deps: MinimapDeps) {
  const {
    collapsedFiles,
    layout,
    scroller,
    scrollForPerson,
    scrollHeight,
    scrollViewport,
    sectionEstimates,
    sectionModel,
    setScrollHeight,
  } = deps

  const minimapMarks = new Map<string, MinimapMark[]>()
  const [minimapVer, setMinimapVer] = createSignal(0)
  const [minimapCanvas, setMinimapCanvas] = createSignal<HTMLCanvasElement>()
  const updateMinimapMarks = (path: string, marks: MinimapMark[]) => {
    minimapMarks.set(path, marks)
    setMinimapVer((v) => v + 1)
  }
  const scrollFromMinimap = (clientY: number) => {
    const canvas = minimapCanvas()
    const root = scroller()
    if (!canvas || !root) return
    const rect = canvas.getBoundingClientRect()
    if (rect.height <= 0) return
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    scrollForPerson(ratio * root.scrollHeight - root.clientHeight / 2)
  }
  const drawMinimap = (canvas: HTMLCanvasElement, root: HTMLElement) => {
    const { files, offsets } = sectionModel()
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.round(rect.width * dpr)
    const h = Math.round(rect.height * dpr)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const g = canvas.getContext("2d")
    if (!g) return
    g.clearRect(0, 0, w, h)
    const totalH = Math.max(root.scrollHeight, 1)
    setScrollHeight(root.scrollHeight)
    const tickH = Math.max(2 * dpr, Math.round(2 * dpr))
    const padX = Math.round(2 * dpr)
    const barW = Math.max(2 * dpr, w - padX * 2)
    // Thousands of files share a few hundred pixel rows, so each row keeps only the last mark that lands on it and
    // the canvas is filled once per run of equal rows.
    const pixels = new Uint8Array(h)
    const paint = (offset: number, code: number) => {
      const y = Math.round((offset / totalH) * (h - tickH))
      pixels.fill(code, Math.max(0, y), Math.min(h, y + tickH))
    }
    const { tints } = sectionEstimates()
    const collapsed = unwrap(collapsedFiles)
    for (let i = 0; i < files.length; i++) {
      const secTop = offsets[i]
      const secH = offsets[i + 1] - secTop
      const marks = collapsed[files[i].path] ? undefined : minimapMarks.get(files[i].path)
      if (marks && marks.length > 0) {
        for (const mark of marks) paint(secTop + mark.ratio * secH, MINIMAP_CODES[mark.kind])
      } else if (tints[i]) paint(secTop, tints[i])
    }
    for (let y = 0; y < h;) {
      const code = pixels[y]
      let end = y + 1
      while (end < h && pixels[end] === code) end++
      if (code) {
        g.fillStyle = MINIMAP_COLORS[code]
        g.fillRect(padX, y, barW, end - y)
      }
      y = end
    }
  }
  // Marks redraw when the files, their heights or their changes do, at most every MINIMAP_REDRAW_MS since sections
  // settle continuously while scrolling; scrolling itself only moves the thumb, a separate element.
  let minimapTimer: ReturnType<typeof setTimeout> | undefined
  let minimapFrame = 0
  onCleanup(() => {
    clearTimeout(minimapTimer)
    cancelAnimationFrame(minimapFrame)
  })
  const scheduleMinimap = () => {
    if (minimapTimer !== undefined) return
    minimapTimer = setTimeout(() => {
      minimapFrame = requestAnimationFrame(() => {
        minimapTimer = undefined
        untrack(() => {
          const canvas = minimapCanvas()
          const root = scroller()
          if (canvas && root) drawMinimap(canvas, root)
        })
      })
    }, MINIMAP_REDRAW_MS)
  }
  createEffect(() => {
    const canvas = minimapCanvas()
    const root = scroller()
    void sectionModel()
    void minimapVer()
    void layout()
    if (!canvas || !root) return
    scheduleMinimap()
    const observer = new ResizeObserver(scheduleMinimap)
    observer.observe(canvas)
    onCleanup(() => observer.disconnect())
  })
  const minimapThumb = () => {
    const total = scrollHeight()
    const vp = scrollViewport()
    if (total <= vp.height || vp.height <= 0) return undefined
    return { top: `${(vp.top / total) * 100}%`, height: `${(vp.height / total) * 100}%` }
  }
  return { minimapMarks, minimapThumb, scrollFromMinimap, setMinimapCanvas, setMinimapVer, updateMinimapMarks }
}
