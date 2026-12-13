import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { isRasterImagePath } from "../../image-types"
import type { ChangedFile } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import { countsIn, isLargeDiff, minimizedOf, statusOf } from "../file-state"
import {
  BODY_PADDING,
  EMPTY_BODY_HEIGHT,
  FILE_HEAD_HEIGHT,
  GAP_HEIGHT,
  GATE_HEIGHT,
  IMAGE_BODY_HEIGHT,
  LINE_HEIGHT,
  MIN_VIEWPORT_PX,
  SECTION_OVERSCAN_PX,
} from "../layout"
import type { DiffMode } from "../modes"
import type { PrRef } from "../pr-ref"
import { MINIMAP_CODES, type MinimapMark, sectionAt } from "../rows"
import type { createFileList } from "./files"
import type { createLineSelect } from "./line-select"
import type { createMinimap } from "./minimap"
import type { createScroll } from "./scroll"

export type SectionsDeps = {
  chunkMemory: ReturnType<typeof createLineSelect>["chunkMemory"]
  collapsedFiles: ReturnType<typeof createFileList>["collapsedFiles"]
  contextLines: ReturnType<typeof createFileList>["contextLines"]
  deps: ChangesPanelDeps
  filesVersion: Accessor<number>
  layout: ReturnType<typeof createFileList>["layout"]
  listed: ReturnType<typeof createFileList>["listed"]
  listedPaths: ReturnType<typeof createFileList>["listedPaths"]
  listReady: ReturnType<typeof createScroll>["listReady"]
  minimapMarks: Map<string, MinimapMark[]>
  mode: () => DiffMode
  place: ReturnType<typeof createScroll>["place"]
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  scrollViewport: ReturnType<typeof createScroll>["scrollViewport"]
  sectionHeights: Map<string, number>
  sections: Map<string, HTMLElement>
  setMinimapVer: ReturnType<typeof createMinimap>["setMinimapVer"]
  showAllLines: ReturnType<typeof createFileList>["showAllLines"]
}

export function createSections(input: SectionsDeps) {
  const {
    chunkMemory,
    collapsedFiles,
    contextLines,
    deps,
    filesVersion,
    layout,
    listed,
    listedPaths,
    listReady,
    minimapMarks,
    mode,
    place,
    props,
    scrollViewport,
    sectionHeights,
    sections,
    setMinimapVer,
    showAllLines,
  } = input
  // Only the file sections near the viewport are mounted; spacers stand in for the rest, sized from each section's
  // last measured height, or an estimate until it has been on screen, so a change to thousands of files keeps a
  // small DOM.
  const [heightsVersion, setHeightsVersion] = createSignal(0)
  createEffect(
    on(
      [
        mode,
        layout,
        () => deps.prefs.wrap(),
        () => deps.prefs.ignoreWhitespace(),
        contextLines,
        showAllLines,
        () => props.directory,
      ],
      () => {
        // Mounted sections keep theirs: a section whose size doesn't change gets no new measurement.
        for (const path of [...sectionHeights.keys()]) if (!sections.has(path)) sectionHeights.delete(path)
        chunkMemory.clear()
        for (const path of [...minimapMarks.keys()]) if (!sections.has(path)) minimapMarks.delete(path)
        setHeightsVersion((v) => v + 1)
        setMinimapVer((v) => v + 1)
      },
      { defer: true },
    ),
  )
  const sectionObserver = new ResizeObserver((entries) => {
    let changed = false
    for (const entry of entries) {
      const element = entry.target
      if (!(element instanceof HTMLElement)) continue
      const path = element.dataset.path
      if (!path || !element.isConnected || unwrap(collapsedFiles)[path]) continue
      // A placeholder echoes the height the section was given, which says nothing new once it has been measured.
      if (sectionHeights.has(path) && element.querySelector(".wcp-placeholder")) continue
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- older WebKit leaves out borderBoxSize
      const height = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight
      // A section always has its header, so no height means the panel is hidden, not that the section shrank.
      if (height === 0 || sectionHeights.get(path) === height) continue
      sectionHeights.set(path, height)
      changed = true
    }
    if (changed) setHeightsVersion((v) => v + 1)
  })
  onCleanup(() => sectionObserver.disconnect())
  const bindSection = (path: string, element: HTMLElement) => {
    sections.set(path, element)
    sectionObserver.observe(element)
    onCleanup(() => {
      sectionObserver.unobserve(element)
      if (sections.get(path) === element) sections.delete(path)
    })
  }
  const [forcedFiles, setForcedFiles] = createStore<Partial<Record<string, boolean>>>({})
  const [svgPreviews, setSvgPreviews] = createStore<Partial<Record<string, boolean>>>({})
  const estimateHeight = (
    file: ChangedFile,
    index: number,
    state: { collapsed: boolean; forced: boolean; mode: DiffMode; context: number },
  ) => {
    const head = FILE_HEAD_HEIGHT + 1 + (index === 0 ? 0 : 1)
    if (state.collapsed) return head
    if (!state.forced && (minimizedOf(file, state.mode) || isLargeDiff(file, state.mode))) return head + GATE_HEIGHT
    if (state.mode !== "turn" && isRasterImagePath(file.path)) return head + IMAGE_BODY_HEIGHT
    const { added, deleted } = countsIn(file, state.mode)
    const changed = added + deleted
    if (changed === 0) return head + EMPTY_BODY_HEIGHT
    if (statusOf(file, state.mode) === "A") return head + changed * LINE_HEIGHT + BODY_PADDING
    const hunks = Math.min(50, Math.ceil(changed / 6))
    const rows = changed + 2 * state.context * hunks
    return head + rows * LINE_HEIGHT + (hunks - 1) * GAP_HEIGHT + BODY_PADDING
  }
  // Estimates only change with the files and settings; a section measuring itself only redoes the sums below.
  const sectionEstimates = createMemo(() => {
    void filesVersion()
    const files = listed()
    const currentMode = mode()
    const context = contextLines()
    // Only the collapsed and forced flags are tracked per file; the files' own fields come with filesVersion.
    const paths = listedPaths()
    const collapsed = new Uint8Array(files.length)
    const forced = new Uint8Array(files.length)
    for (let i = 0; i < files.length; i++) {
      collapsed[i] = collapsedFiles[paths[i]] ? 1 : 0
      forced[i] = forcedFiles[paths[i]] ? 1 : 0
    }
    return untrack(() => {
      const estimates = new Float64Array(files.length)
      // The minimap's mark for a file whose diff hasn't been on screen: a faint tick in its larger change's colour.
      const tints = new Uint8Array(files.length)
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        estimates[i] = estimateHeight(file, i, {
          collapsed: !!collapsed[i],
          forced: !!forced[i],
          mode: currentMode,
          context,
        })
        const { added, deleted } = countsIn(file, currentMode)
        if (file.binary || isRasterImagePath(file.path)) {
          // Line counts say nothing about a binary change (an LFS pointer always counts a couple), so go by status.
          const status = statusOf(file, currentMode)
          tints[i] = status === "A" ? MINIMAP_CODES.a : status === "D" ? MINIMAP_CODES.d : MINIMAP_CODES.b
        } else
          tints[i] = !added && !deleted ? 0 : added >= deleted ? MINIMAP_CODES.addedFile : MINIMAP_CODES.deletedFile
      }
      return { files, estimates, collapsed, tints }
    })
  })
  // Where each listed file's section starts; offsets[files.length] is where the last one ends.
  const sectionModel = createMemo(() => {
    void heightsVersion()
    const { files, estimates, collapsed } = sectionEstimates()
    const offsets = new Float64Array(files.length + 1)
    for (let i = 0; i < files.length; i++) {
      const measured = collapsed[i] ? undefined : sectionHeights.get(files[i].path)
      offsets[i + 1] = offsets[i] + (measured ?? estimates[i])
    }
    return { files, offsets }
  })
  const sectionWindow = createMemo(
    () => {
      const { files, offsets } = sectionModel()
      const vp = scrollViewport()
      const from = vp.top - SECTION_OVERSCAN_PX
      const to = vp.top + Math.max(vp.height, MIN_VIEWPORT_PX) + SECTION_OVERSCAN_PX
      const start = Math.min(files.length, sectionAt(offsets, from))
      const end = Math.min(files.length, sectionAt(offsets, to) + 1)
      return { start, end, top: offsets[start], bottom: offsets[files.length] - offsets[end] }
    },
    undefined,
    {
      equals: (a, b) => a.start === b.start && a.end === b.end && a.top === b.top && a.bottom === b.bottom,
    },
  )
  // Sections settling at their measured height and files being listed, leaving or collapsing all move the
  // sections, so the anchor is placed again; a view's files arriving after it's shown restore its spot. The
  // browser's own scroll anchoring is off for the diff column; it picks a row as its anchor, and loses it whenever
  // that row is re-rendered in the same frame.
  createEffect(() => {
    void sectionModel()
    void listReady()
    untrack(place)
  })
  const windowFiles = createMemo(() => {
    const { start, end } = sectionWindow()
    return sectionModel().files.slice(start, end)
  })
  // The body height a section's placeholder takes while the diff loads: what it last measured with the current
  // settings, else its estimate. A section mounting again then keeps its height instead of shrinking to the
  // estimate and growing back once its diff is shown, which would move everything below it twice.
  const bodyEstimate = (file: ChangedFile) =>
    (sectionHeights.get(file.path) ??
      untrack(() =>
        estimateHeight(file, 1, {
          collapsed: false,
          forced: !!forcedFiles[file.path],
          mode: mode(),
          context: contextLines(),
        }),
      )) -
    (FILE_HEAD_HEIGHT + 2)
  const sectionOffset = (path: string) => {
    const { files, offsets } = sectionModel()
    const index = files.findIndex((file) => file.path === path)
    return index === -1 ? undefined : offsets[index]
  }
  return {
    bindSection,
    bodyEstimate,
    forcedFiles,
    sectionEstimates,
    sectionModel,
    sectionOffset,
    sectionWindow,
    setForcedFiles,
    setHeightsVersion,
    setSvgPreviews,
    svgPreviews,
    windowFiles,
  }
}
